import type { Runtime } from '../config'
import { contextFacts, type DelegatedProjection, isContextual } from './actor-projection'
import { type ArtefactAccess, accessRankSql, type InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, prepareAudience } from './artefact-grants'
import { diagnostic, type Visibility } from './artefact-head'
import { requireIdentifiedPower } from './contextual-opening'
import { ContextRefusal } from './creation-context'
import {
  auditDetail,
  classify,
  type Descriptor,
  mayReceive,
  plan,
  presentation,
  type RequestedChange,
  StaleAudience,
} from './delegated-audience-plan'
import { type Row, readState, resultSql, type State, snapshotSql, state } from './delegated-audience-state'
import {
  checkDelegatedGrantWrite,
  checkRequestedGrants,
  prepareDelegatedGrants,
  removeDelegatedGrants,
  upsertDelegatedGrants,
} from './delegated-grants'
import {
  externalOpeningGuard,
  openingRefusal,
  refusedOpening,
  requireExternalOpening,
} from './external-sharing'
import { describeByReference } from './group-query'
import type { Affiliation } from './index'
import { newShareLink, requireShareLinkRoom } from './new-share-link'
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
  // Contract version 2 only: also creates one share link, in the same batch.
  shareLink?: true
}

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
): Promise<DelegatedAudience & { shareLink?: { id: string; url: string } }> {
  const db = runtime.env.DB
  if (change.shareLink && !isContextual(actor)) throw new Error('A combined share link requires version 2')
  const { internalAccess, visibility } = prepareAudience({
    internalAccess: change.internalAccess,
    visibility: change.visibility,
  })
  if (change.groups) checkRequestedGrants(change.groups)
  const current = await readState(db, actor, slug, expectedId)
  const { facts, ensure, instance } = actor.delegated
  // The Manage form always sends both lists; empty, they name no group.
  const listed = change.removed ? change.groups?.length || change.removed.length : change.groups
  const asks = !isContextual(actor) || !!listed || !!change.removeHidden
  const grants: DelegatedAudienceChange = asks ? change : {}
  if (isContextual(actor)) {
    // What is refused without the application is refused before it is asked anything (§6.3).
    const added = grants.groups && { instance, writes: JSON.stringify(grants.groups) }
    const known = {
      visibility,
      internalAccess,
      link: change.shareLink,
      ...(added && { delegatedGroups: added }),
    }
    await requireExternalOpening(db, runtime.config, actor, current.id, known)
    if (asks && current.context === null) throw new ContextRefusal('unbound_context')
  }
  const refs = [...new Set([...current.stored, ...(grants.groups ?? [])].map((grant) => grant.reference))]
  const described = asks ? await describeByReference(describer, refs) : undisclosed(refs)
  // A hidden group that already holds a grant passed the ceiling above. The service gets the same refusal,
  // which must not tell it from one that holds none.
  if (
    isContextual(actor) &&
    actor.delegated.service &&
    grants.groups?.some(({ reference }) => !described.get(reference)?.discoverable)
  )
    throw new ContextRefusal('ceiling_route')
  const decided = await plan(
    runtime.config,
    binding(actor, current),
    current.stored,
    described,
    grants,
    (added) => {
      if (isContextual(actor)) requireIdentifiedPower(contextFacts(actor, current.context ?? ''), added)
    },
  ).catch(async (error: unknown) => {
    if (!isContextual(actor) || !(error instanceof StaleAudience)) throw error
    // The description took time: only who is still a Manager of this document sees its audience.
    await readState(db, actor, slug, current.id)
    throw new StaleAudience(await present(runtime, actor, current, described))
  })
  const { removed, writes } = decided
  const grantsChanged = removed.length > 0 || writes.length > 0
  const internalChanged = internalAccess !== null && internalAccess !== current.internalAccess
  const visibilityChanged = visibility !== null && visibility !== current.visibility
  const now = Date.now()
  const { id } = current
  const audits: [string, object][] = []
  if (grantsChanged || internalChanged) {
    const access = { before: current.internalAccess, after: internalAccess ?? current.internalAccess }
    audits.push(['artefact.audience', auditDetail(access, decided)])
  }
  if (visibilityChanged) audits.push(['artefact.visibility', { visibility }])
  const prepared = writes.length ? prepareDelegatedGrants(writes) : null
  const link = change.shareLink && (await newShareLink(db, runtime.config, actor, { id, slug }))
  // A change writes the actor's reference, so `ensure` runs first, but only for a change.
  const statements = audits.length || link ? [ensure] : []
  // Before the guard below reads its own `changes()`, against the audience it compares.
  const routes = {
    visibility,
    internalAccess,
    link: change.shareLink,
    ...(prepared && { delegatedGroups: { instance, writes: prepared } }),
  }
  const opening = externalOpeningGuard(db, runtime.config, actor, id, routes)
  if (opening) statements.push(opening)
  // Under the rank held before the change, which may lower the actor's own.
  if (link) statements.push(...link.insert)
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
      throw await openingRefusal(db, runtime.config, actor, id, routes)
    }
    if (
      !/NOT NULL constraint failed: (artefacts\.internal_access|audit_log\.detail_json)\b/.test(
        diagnostic(error),
      )
    )
      throw error
  }
  if (updated) {
    const audience = await present(runtime, actor, state(updated), described)
    return link ? { ...audience, shareLink: { id: link.id, url: link.url } } : audience
  }
  // Refused by the guard: report lost authority or a replaced artefact, else a concurrent change.
  await readState(db, actor, slug, id)
  if (link) await requireShareLinkRoom(db, id)
  throw new ArtefactError('conflict', 'Artefact changed')
}
