import type { Runtime } from '../config'
import { type DelegatedProjection, isContextual } from './actor-projection'
import {
  type ArtefactAccess,
  accessRankSql,
  type InternalAccess,
  requireArtefactAccess,
  requireMember,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, prepareAudience } from './artefact-grants'
import { checkArtefactId, checkSlug, diagnostic, type Visibility } from './artefact-head'
import {
  auditDetail,
  classify,
  type Descriptor,
  mayReceive,
  plan,
  presentation,
  type RequestedChange,
  type StoredGrant,
} from './delegated-audience-plan'
import {
  checkDelegatedGrantWrite,
  checkRequestedGrants,
  prepareDelegatedGrants,
  removeDelegatedGrants,
  upsertDelegatedGrants,
} from './delegated-grants'
import { ExternalSharingError, externalOpeningGuard, refusedOpening } from './external-sharing'
import { describeByReference } from './group-query'
import type { Affiliation } from './index'
import type { GroupQuery } from './provider-client'

// The one owner of delegated audience decisions (ADR-0002 §3, #319). A Manager, checked with the
// operation's facts, sees and edits only the grants of groups the application lets them discover.
// Grants to hidden groups stay in place, show only as active and inactive counts, and go only through
// a collective removal of exactly the hidden grants presented (`delegated-audience-plan.ts`).
// Each operation makes at most one group description, stores no label, and writes in one batch whose
// guard refuses it whole if authority, the audience or any grant of the instance changed since it was
// read. Grants of other instances and local group grants are never read or written here.

// The operation's group query: one description, after the actor lookup (`lookupActor`).
export type GroupDescriber = Pick<GroupQuery, 'describe'>

type VisibleGrant = {
  reference: string
  label: string
  kind: string
  affiliation: Affiliation
  active: boolean
  access: ArtefactAccess
}
export type DelegatedAudience = {
  visibility: Visibility
  internalAccess: InternalAccess
  // Counts every grant of the instance, so hidden grants alone still make a Groups audience.
  preset: AudiencePreset
  groups: VisibleGrant[]
  hidden: { active: number; inactive: number }
  // Pass it back with a change of grants; it confirms what this view showed, hidden grants included.
  presentation: string
}
// A group chosen for this audience but not granted yet, as the application describes it now. A choice is
// no authorization: only a group that may become a recipient is offered, and any other choice is
// reported without saying why, since it may hold a hidden grant.
export type OfferedAudience = DelegatedAudience & {
  offered?: Omit<VisibleGrant, 'access' | 'active'>
  choiceLost: boolean
}
export type DelegatedAudienceChange = RequestedChange & {
  internalAccess?: InternalAccess
  visibility?: Visibility
}

type Row = {
  id: string
  visibility: Visibility
  internalAccess: InternalAccess
  rank: number
  grants: string
}
type State = Row & { stored: StoredGrant[]; version: number }

// The version of the instance's grants on the artefact: how many changes of them were committed.
// Equal values and an equal time do not make a recreated grant the one presented (#327), so neither
// the presentation nor the guard compares grants alone. Every write of these grants is
// `setDelegatedAudience`, which records in the same batch an `artefact.audience` entry by a delegated
// actor of the instance whose grants differ before and after (`auditDetail`); internal access alone
// leaves them equal and does not count. Entries are never deleted, so the count only grows, whatever
// the clock or the order of entries with equal times.
function versionSql(facts: string) {
  return `(SELECT count(*) FROM audit_log change
    JOIN members author ON author.id = change.member_id AND author.kind = 'delegated'
      AND author.delegated_instance = json_extract(${facts}, '$.instance')
    WHERE change.artefact_id = a.id AND change.action = 'artefact.audience'
      AND (json_extract(change.detail_json, '$.before.groups') IS NOT json_extract(change.detail_json, '$.after.groups')
        OR json_extract(change.detail_json, '$.before.hiddenGroups')
          IS NOT json_extract(change.detail_json, '$.after.hiddenGroups')))`
}

// The artefact's grants of the facts' instance and their version, in a stable order and text.
function snapshotSql(facts: string) {
  return `json_object('version', ${versionSql(facts)}, 'grants', (SELECT json_group_array(json_object(
    'reference', delegated_group, 'affiliation', delegated_affiliation, 'access', access,
    'grantedBy', granted_by, 'grantedAt', granted_at) ORDER BY delegated_group)
    FROM artefact_grants WHERE artefact_id = a.id AND group_id IS NULL
      AND delegated_instance = json_extract(${facts}, '$.instance')))`
}
const stateColumns = `SELECT a.id, a.visibility, a.internal_access AS internalAccess, `.concat(
  accessRankSql('a', '?2', '?3'),
  ' AS rank, ',
  snapshotSql('?3'),
  ' AS grants FROM artefacts a WHERE ',
)
const headSql = stateColumns.concat('a.slug = ?1 AND a.deleted_at IS NULL')
const resultSql = stateColumns.concat('a.id = ?1')

// Writes only when the artefact, the Manager rank under these facts, the audience and every grant
// of the instance are still those the decision read; otherwise the NOT NULL failure aborts the batch.
const guardSql = `UPDATE artefacts AS a
  SET internal_access = CASE WHEN a.slug = ?5 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?6', '?7'),
  ` = 3 AND a.internal_access = ?8 AND a.visibility = ?9 AND `,
  snapshotSql('?7'),
  ` = ?10 THEN COALESCE(?1, a.internal_access) END,
    visibility = COALESCE(?2, a.visibility),
    updated_at = CASE WHEN ?11 THEN MAX(?3, a.updated_at) ELSE a.updated_at END
  WHERE a.id = ?4`,
)

const auditSql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN changes() = 1 THEN ?6 END)`

function state(row: Row): State {
  const { version, grants } = JSON.parse(row.grants) as { version: number; grants: StoredGrant[] }
  return { ...row, stored: grants, version }
}

async function readState(db: D1Database, actor: DelegatedProjection, slug: string, expectedId?: string) {
  requireMember(actor)
  checkSlug(slug)
  const row = await db.prepare(headSql).bind(slug, actor.id, actor.delegated.facts).first<Row>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(row.rank, 'manager')
  checkArtefactId(row, expectedId)
  return state(row)
}

function binding(actor: DelegatedProjection, { id, version }: State) {
  return { identity: actor.delegated.identity, artefactId: id, version }
}

async function present(
  { config }: Runtime,
  actor: DelegatedProjection,
  current: State,
  described: Map<string, Descriptor>,
): Promise<DelegatedAudience> {
  const classified = classify(current.stored, described)
  const { visible, summary } = classified
  const { visibility, internalAccess } = current
  return {
    visibility,
    internalAccess,
    preset: audiencePreset({ visibility, internalAccess, hasGroups: current.stored.length > 0 }),
    groups: visible.map(([{ reference, affiliation, access }, { label, kind, active }]) => ({
      reference,
      label,
      kind,
      affiliation,
      active,
      access,
    })),
    hidden: summary,
    presentation: await presentation(config, binding(actor, current), classified),
  }
}

// The audience a Manager may edit, for one operation and its one group description.
export async function delegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  slug: string,
  expectedId?: string,
  choice?: string,
): Promise<OfferedAudience> {
  const current = await readState(runtime.env.DB, actor, slug, expectedId)
  const refs = new Set(current.stored.map(({ reference }) => reference))
  if (choice !== undefined) refs.add(choice)
  const described = await describeByReference(describer, [...refs])
  const audience = await present(runtime, actor, current, described)
  if (choice === undefined || audience.groups.some(({ reference }) => reference === choice))
    return { ...audience, choiceLost: false }
  // A stored grant that is not visible is hidden, so it is never offered either.
  const group = described.get(choice) as Descriptor
  if (!mayReceive(group)) return { ...audience, choiceLost: true }
  const { label, kind, affiliation } = group
  return { ...audience, offered: { reference: choice, label, kind, affiliation }, choiceLost: false }
}

// What a version 2 change that names no group knows about the stored grants: it asks nothing about them
// (contextual-authority-v2 §9), keeps them and only counts them.
const undisclosed = (refs: string[]) =>
  new Map<string, Descriptor>(refs.map((ref) => [ref, { ref, discoverable: false, active: true }]))

export async function setDelegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId?: string,
): Promise<DelegatedAudience> {
  const db = runtime.env.DB
  const { internalAccess, visibility } = prepareAudience({
    internalAccess: change.internalAccess,
    visibility: change.visibility,
  })
  if (change.groups) checkRequestedGrants(change.groups)
  const current = await readState(db, actor, slug, expectedId)
  // #348 owns explicit grants under contract version 2. The Manage form always sends both lists.
  const listed = change.removed ? change.groups?.length || change.removed.length : change.groups
  if (isContextual(actor) && (listed || change.removeHidden))
    throw new ArtefactError('forbidden', 'Changing group grants is not available')
  const grants: DelegatedAudienceChange = isContextual(actor) ? {} : change
  const refs = [...new Set([...current.stored, ...(grants.groups ?? [])].map((grant) => grant.reference))]
  const described = isContextual(actor) ? undisclosed(refs) : await describeByReference(describer, refs)
  const decided = await plan(runtime.config, binding(actor, current), current.stored, described, grants)
  const { removed, writes } = decided
  const grantsChanged = removed.length > 0 || writes.length > 0
  const internalChanged = internalAccess !== null && internalAccess !== current.internalAccess
  const visibilityChanged = visibility !== null && visibility !== current.visibility
  const now = Date.now()
  const { id } = current
  const { facts, ensure, instance } = actor.delegated
  const audits: [string, object][] = []
  if (grantsChanged || internalChanged) {
    const access = { before: current.internalAccess, after: internalAccess ?? current.internalAccess }
    audits.push(['artefact.audience', auditDetail(access, decided)])
  }
  if (visibilityChanged) audits.push(['artefact.visibility', { visibility }])
  const prepared = writes.length ? prepareDelegatedGrants(writes) : null
  // A change writes the actor's reference, so `ensure` runs first, but only for a change.
  const statements = audits.length ? [ensure] : []
  // Before the guard below reads its own `changes()`, against the audience it compares.
  const opening = externalOpeningGuard(db, runtime.config, actor, id, {
    visibility,
    internalAccess,
    ...(prepared && { delegatedGroups: { instance, writes: prepared } }),
  })
  if (opening) statements.push(opening)
  statements.push(
    db
      .prepare(guardSql)
      .bind(
        internalAccess,
        visibility,
        now,
        id,
        slug,
        actor.id,
        facts,
        current.internalAccess,
        current.visibility,
        current.grants,
        audits.length ? 1 : 0,
      ),
    // Each entry follows the guard or the previous entry; one that follows no change (the artefact is
    // gone) has no detail and aborts the batch, `ensure` included.
    ...audits.map(([action, detail]) =>
      db.prepare(auditSql).bind(crypto.randomUUID(), now, actor.id, action, id, JSON.stringify(detail)),
    ),
  )
  // Removals first, so a replacement at the 50-grant cap makes room before it adds.
  if (removed.length) statements.push(removeDelegatedGrants(db, id, instance, removed))
  if (prepared) statements.push(upsertDelegatedGrants(db, { id, actorId: actor.id, now }, instance, prepared))
  statements.push(db.prepare(resultSql).bind(id, actor.id, facts))
  let updated: Row | undefined
  try {
    updated = (await db.batch<Row>(statements)).at(-1)?.results[0]
  } catch (error) {
    checkDelegatedGrantWrite(error)
    if (refusedOpening(error)) {
      await readState(db, actor, slug, id)
      throw new ExternalSharingError()
    }
    if (
      !/NOT NULL constraint failed: (artefacts\.internal_access|audit_log\.detail_json)\b/.test(
        diagnostic(error),
      )
    )
      throw error
  }
  if (updated) return present(runtime, actor, state(updated), described)
  // Refused by the guard: report lost authority or a replaced artefact, else a concurrent change.
  await readState(db, actor, slug, id)
  throw new ArtefactError('conflict', 'Artefact changed')
}
