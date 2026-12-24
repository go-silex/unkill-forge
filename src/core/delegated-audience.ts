import type { Runtime } from '../config'
import { contextFacts, type DelegatedProjection, inheritsRank, isContextual } from './actor-projection'
import { accessRankSql, type InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { prepareAudience } from './artefact-grants'
import { diagnostic, type Visibility } from './artefact-head'
import { recipientRefusal, refuseInternalLevel, requireIdentifiedPower } from './contextual-opening'
import { ContextRefusal } from './creation-context'
import {
  auditDetail,
  type Descriptor,
  plan,
  type RequestedChange,
  StaleAudience,
} from './delegated-audience-plan'
import {
  type Row,
  readState,
  releaseToManager,
  resultSql,
  type State,
  snapshotSql,
  state,
} from './delegated-audience-state'
import {
  binding,
  type DelegatedAudience,
  type OfferedAudience,
  present,
  withChoice,
} from './delegated-audience-view'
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
import { describeByReference, describeForChange } from './group-query'
import { newShareLink, requireShareLinkRoom } from './new-share-link'
import type { GroupQuery } from './provider-client'
import { changedSinceReview, reviewedLinksGuard } from './reviewed-links'

// The one owner of delegated audience decisions (ADR-0002 §3, #319). A Manager, checked with the
// operation's facts, sees and edits only the grants of groups the application lets them discover.
// Grants to hidden groups stay in place, show only as active and inactive counts, and go only through
// a collective removal of exactly the hidden grants presented (`delegated-audience-plan.ts`).
// Each operation makes at most one group description, stores no label, and writes in one batch whose
// guard refuses it whole if authority, the audience or any grant of the instance changed since it was
// read. Grants of other instances and local group grants are never read or written here.

// The operation's group query: one description, after the actor lookup (`lookupActor`).
export type GroupDescriber = Pick<GroupQuery, 'describe'>

export type DelegatedAudienceChange = RequestedChange & {
  internalAccess?: InternalAccess
  visibility?: Visibility
  // Contract version 2 only: also creates one share link, in the same batch.
  shareLink?: true
  // What a review showed, `links` being the mark of the share links (`reviewed-links.ts`): the change is
  // refused once any of it is no longer current.
  from?: { visibility?: Visibility; internalAccess?: InternalAccess; links?: string }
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
  return withChoice(await present(runtime, actor, current, described), described, choice)
}

// What a version 2 change that names no group knows about the stored grants: it asks nothing about them
// (contextual-authority-v2 §9), keeps them and only counts them.
const undisclosed = (refs: string[]) =>
  new Map<string, Descriptor>(refs.map((ref) => [ref, { ref, discoverable: false, active: true }]))

type Decision = Awaited<ReturnType<typeof decide>>

// Decides a change on the document as it is now, then finishes with it: the write, or the review of what
// the write would do. Under a contextual contract the outcome of both is released as one
// (`releaseToManager`); `written` says that finishing commits.
export async function decideAudience<T>(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId: string | undefined,
  finish: (decision: Decision) => Promise<T>,
  written = false,
): Promise<T> {
  const db = runtime.env.DB
  if (change.shareLink && !isContextual(actor))
    throw new Error('A combined share link requires a contextual version')
  const asked = prepareAudience({
    // Refused below whatever it holds, once the actor is known to manage the document.
    internalAccess: inheritsRank(actor) ? undefined : change.internalAccess,
    visibility: change.visibility,
  })
  if (change.groups) checkRequestedGrants(change.groups)
  const current = await readState(db, actor, slug, expectedId)
  const work = async () => finish(await decide(runtime, actor, describer, change, current, asked))
  return isContextual(actor) ? releaseToManager(db, actor, { slug, id: current.id }, work, written) : work()
}

// Everything a change is refused for before it is written, and what it would write otherwise.
async function decide(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  change: DelegatedAudienceChange,
  current: State,
  { internalAccess, visibility }: ReturnType<typeof prepareAudience>,
) {
  refuseInternalLevel(actor, change)
  const { from } = change
  if (
    (from?.visibility ?? current.visibility) !== current.visibility ||
    (from?.internalAccess ?? current.internalAccess) !== current.internalAccess
  )
    throw changedSinceReview()
  const { instance } = actor.delegated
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
    await requireExternalOpening(runtime.env.DB, runtime.config, actor, current.id, known)
    if (asks && current.context === null) throw new ContextRefusal('unbound_context')
  }
  const refs = [...new Set([...current.stored, ...(grants.groups ?? [])].map((grant) => grant.reference))]
  const described = asks ? await describeForChange(actor, describer, refs, grants.groups) : undisclosed(refs)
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
    const audience = await present(runtime, actor, current, described)
    const granted = new Set(audience.groups.map(({ reference }) => reference))
    const added = grants.groups?.find(({ reference }) => !granted.has(reference))?.reference
    const chosen = added === undefined ? undefined : described.get(added)
    const refusal = chosen ? recipientRefusal(actor, current.context, chosen) : null
    throw new StaleAudience<OfferedAudience>(withChoice(audience, described, added, refusal), current.context)
  })
  return { current, described, decided, visibility, internalAccess, namesGroups: asks }
}

type Written = DelegatedAudience & { shareLink?: { id: string; url: string } }

export function setDelegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId?: string,
): Promise<Written> {
  const finish = (decision: Decision) => write(runtime, actor, slug, change, decision)
  return decideAudience(runtime, actor, describer, slug, change, expectedId, finish, true)
}

async function write(
  runtime: Runtime,
  actor: DelegatedProjection,
  slug: string,
  change: DelegatedAudienceChange,
  { current, described, decided, visibility, internalAccess }: Decision,
): Promise<Written> {
  const db = runtime.env.DB
  const { facts, ensure, instance } = actor.delegated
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
  const reviewed = change.from?.links
  if (reviewed !== undefined) statements.push(await reviewedLinksGuard(db, id, reviewed))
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
  if (reviewed !== undefined) await reviewedLinksGuard(db, id, reviewed)
  if (link) await requireShareLinkRoom(db, id)
  throw new ArtefactError('conflict', 'Artefact changed')
}
