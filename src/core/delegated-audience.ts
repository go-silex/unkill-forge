import type { Runtime } from '../config'
import type { Description } from './actor-confirmation'
import type { DelegatedProjection } from './actor-projection'
import {
  type ArtefactAccess,
  accessRankSql,
  type InternalAccess,
  requireArtefactAccess,
  requireMember,
} from './artefact-access'
import { auditVisibilitySql } from './artefact-audience'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, prepareAudience } from './artefact-grants'
import { checkArtefactId, checkSlug, diagnostic, type Visibility } from './artefact-head'
import { auditChange } from './audit'
import {
  auditDetail,
  classify,
  type Descriptor,
  hiddenConfirmation,
  plan,
  type RequestedChange,
  type StoredGrant,
} from './delegated-audience-plan'
import {
  checkDelegatedGrantWrite,
  prepareDelegatedGrants,
  removeDelegatedGrants,
  upsertDelegatedGrants,
} from './delegated-grants'
import type { Affiliation } from './index'

// The one owner of delegated audience decisions (ADR-0002 §3, #319). A Manager, checked with the
// operation's facts, sees and edits only the grants of groups the application lets them discover.
// Grants to hidden groups stay in place, show only as active and inactive counts, and go only through
// a collective removal confirmed for exactly the hidden grants presented (`delegated-audience-plan.ts`).
// Each operation makes at most one group description, stores no label, and writes in one batch whose
// guard refuses it whole if authority, the audience or any grant of the instance changed since it was
// read. Grants of other instances and local group grants are never read or written here.

// The operation's group query: one description, after the actor lookup (`lookupActor`).
export type GroupDescriber = { describe(refs: readonly string[]): Promise<Description> }

// The group description could not be confirmed: refused temporarily or definitively, nothing written.
export class GroupDescriptionError extends Error {
  constructor(readonly outcome: 'unavailable' | 'identity_mismatch') {
    super(
      outcome === 'unavailable'
        ? 'Group information is temporarily unavailable'
        : 'The identity could not be confirmed',
    )
  }
}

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
  // Present only when hidden grants exist; pass it as `removeHidden` to remove all of them.
  hiddenConfirmation: string | null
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
type State = Row & { stored: StoredGrant[] }

// The artefact's grants of the facts' instance, in a stable order and text.
function snapshotSql(facts: string) {
  return `(SELECT json_group_array(json_object('reference', delegated_group,
    'affiliation', delegated_affiliation, 'access', access, 'grantedBy', granted_by, 'grantedAt', granted_at)
    ORDER BY delegated_group) FROM artefact_grants WHERE artefact_id = a.id AND group_id IS NULL
      AND delegated_instance = json_extract(${facts}, '$.instance'))`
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

function state(row: Row): State {
  return { ...row, stored: JSON.parse(row.grants) as StoredGrant[] }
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

async function describeGroups(describer: GroupDescriber, refs: string[]) {
  if (!refs.length) return new Map<string, Descriptor>()
  const answer = await describer.describe(refs)
  if (answer.outcome !== 'described')
    throw new GroupDescriptionError(answer.outcome === 'unavailable' ? 'unavailable' : 'identity_mismatch')
  return new Map(answer.groups.map((group) => [group.ref, group]))
}

function binding(actor: DelegatedProjection, { id }: State) {
  return { instance: actor.delegated.instance, actorId: actor.id, artefactId: id }
}

async function present(
  { config }: Runtime,
  actor: DelegatedProjection,
  current: State,
  described: Map<string, Descriptor>,
): Promise<DelegatedAudience> {
  const { visible, hidden, summary } = classify(current.stored, described)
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
    hiddenConfirmation: await hiddenConfirmation(config, binding(actor, current), hidden),
  }
}

// The audience a Manager may edit, for one operation and its one group description.
export async function delegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber,
  slug: string,
  expectedId?: string,
) {
  const current = await readState(runtime.env.DB, actor, slug, expectedId)
  const refs = current.stored.map(({ reference }) => reference)
  return present(runtime, actor, current, await describeGroups(describer, refs))
}

export async function setDelegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId?: string,
): Promise<DelegatedAudience> {
  const db = runtime.env.DB
  const { internalAccess, visibility } = prepareAudience({
    internalAccess: change.internalAccess,
    visibility: change.visibility,
  })
  // Shape checks before any query; the recorded affiliation comes from the description below.
  if (change.groups)
    prepareDelegatedGrants(change.groups.map((grant) => ({ ...grant, affiliation: 'internal' })))
  const current = await readState(db, actor, slug, expectedId)
  const requested = (change.groups ?? []).map(({ reference }) => reference)
  const refs = [...new Set([...current.stored.map(({ reference }) => reference), ...requested])]
  const described = await describeGroups(describer, refs)
  const decided = await plan(runtime.config, binding(actor, current), current.stored, described, change)
  const { removed, writes } = decided
  const grantsChanged = removed.length > 0 || writes.length > 0
  const internalChanged = internalAccess !== null && internalAccess !== current.internalAccess
  const visibilityChanged = visibility !== null && visibility !== current.visibility
  const now = Date.now()
  const { id } = current
  const { facts, ensure, instance } = actor.delegated
  const statements = [ensure]
  if (visibility !== null)
    statements.push(
      db.prepare(auditVisibilitySql).bind(crypto.randomUUID(), now, actor.id, visibility, id, slug),
    )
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
        grantsChanged || internalChanged || visibilityChanged ? 1 : 0,
      ),
  )
  // Straight after the guard: the audit entry is written only when the guard updated the row.
  if (grantsChanged || internalChanged) {
    const access = { before: current.internalAccess, after: internalAccess ?? current.internalAccess }
    statements.push(auditChange(db, now, actor.id, 'artefact.audience', auditDetail(access, decided), id))
  }
  // Removals first, so a replacement at the 50-grant cap makes room before it adds.
  if (removed.length) statements.push(removeDelegatedGrants(db, id, instance, removed))
  if (writes.length)
    statements.push(
      upsertDelegatedGrants(db, { id, actorId: actor.id, now }, instance, prepareDelegatedGrants(writes)),
    )
  statements.push(db.prepare(resultSql).bind(id, actor.id, facts))
  let updated: Row | undefined
  try {
    updated = (await db.batch<Row>(statements)).at(-1)?.results[0]
  } catch (error) {
    checkDelegatedGrantWrite(error)
    if (!/NOT NULL constraint failed: artefacts\.internal_access\b/.test(diagnostic(error))) throw error
  }
  if (updated) return present(runtime, actor, state(updated), described)
  // Refused by the guard: report lost authority or a replaced artefact, else a concurrent change.
  await readState(db, actor, slug, id)
  throw new ArtefactError('conflict', 'Artefact changed')
}
