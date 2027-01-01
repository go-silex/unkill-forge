import type { Runtime } from '../config'
import { contextFacts, type DelegatedProjection } from './actor-projection'
import { accessRankSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { prepareAudience } from './artefact-grants'
import { diagnostic, type Visibility } from './artefact-head'
import { hasActiveShareLinksSql } from './audience-level'
import { recipientRefusal, refuseInternalLevel, requireIdentifiedPower } from './context-powers'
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
import { describeForChange } from './group-query'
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

// The operation's group query: one description, after the actor lookup.
export type GroupDescriber = Pick<GroupQuery, 'describe'>

export type DelegatedAudienceChange = RequestedChange & {
  // Always refused: collective access is each person's own rank in the context.
  internalAccess?: unknown
  visibility?: Visibility
  // Whether the ranks people hold in the document's context apply to it; omitted, the choice stays.
  inheritsAccess?: boolean
  // Also creates one share link, in the same batch.
  shareLink?: true
  // What a review showed, `grants` being the version of the group grants and `links` the mark of the share
  // links (`reviewed-links.ts`): the change is refused once any of it is no longer current. `updatedAt` is the
  // version of the document, which every new revision or title advances.
  from?: {
    visibility?: Visibility
    inheritsAccess?: boolean
    grants?: number
    links?: string
    updatedAt?: number
  }
}

// Writes only when the artefact, the Manager rank under these facts, the audience and every grant
// of the instance are still those the decision read; otherwise the NOT NULL failure aborts the batch.
// A change of inherited access also holds to whether share links open the document.
const guardSql = `UPDATE artefacts AS a
  SET internal_access = CASE WHEN a.slug = ?4 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?5', '?6'),
  ` = 3 AND a.visibility = ?7 AND a.inherits_access = ?11
    AND (?10 IS NULL OR ${hasActiveShareLinksSql('a')} = ?12)
    AND (?13 IS NULL OR a.updated_at = ?13) AND `,
  snapshotSql('?6'),
  ` = ?8 THEN a.internal_access END,
    visibility = COALESCE(?1, a.visibility), inherits_access = COALESCE(?10, a.inherits_access),
    updated_at = CASE WHEN ?9 THEN MAX(?2, a.updated_at) ELSE a.updated_at END
  WHERE a.id = ?3`,
)

const auditSql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN changes() = 1 THEN ?6 END)`

// What a change that names no group knows about the stored grants: it asks nothing about them
// keeps them and only counts them.
const undisclosed = (refs: string[]) =>
  new Map<string, Descriptor>(refs.map((ref) => [ref, { ref, discoverable: false, active: true }]))

type Decision = Awaited<ReturnType<typeof decide>>

// Decides a change on the document as it is now, then finishes with it: the write, or the review of what
// the write would do. The outcome of both is released as one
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
  const { visibility } = prepareAudience({ visibility: change.visibility })
  if (change.groups) checkRequestedGrants(change.groups)
  const current = await readState(db, actor, slug, expectedId)
  const work = async () => finish(await decide(runtime, actor, describer, change, current, visibility))
  return releaseToManager(db, actor, { slug, id: current.id }, work, written)
}

// Everything a change is refused for before it is written, and what it would write otherwise.
async function decide(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  change: DelegatedAudienceChange,
  current: State,
  visibility: Visibility | null,
) {
  refuseInternalLevel(change)
  const { from } = change
  const inherited = !!current.inheritsAccess
  if (
    (from?.visibility ?? current.visibility) !== current.visibility ||
    (from?.inheritsAccess ?? inherited) !== inherited
  )
    throw changedSinceReview()
  const { instance } = actor.delegated
  // The Manage form always sends both lists; empty, they name no group.
  const listed = change.removed ? change.groups?.length || change.removed.length : change.groups
  const asks = !!listed || !!change.removeHidden
  // A change that names groups is held to them by its presentation, whose refusal shows the current ones.
  if (!asks && (from?.grants ?? current.version) !== current.version) throw changedSinceReview()
  const grants: DelegatedAudienceChange = asks ? change : {}
  // What is refused without the application is refused before it is asked anything.
  const added = grants.groups && { instance, writes: JSON.stringify(grants.groups) }
  const known = {
    visibility,
    link: change.shareLink,
    inheritsAccess: change.inheritsAccess,
    ...(added && { delegatedGroups: added }),
  }
  await requireExternalOpening(runtime.env.DB, runtime.config, actor, current.id, known)
  if (asks && current.context === null) throw new ContextRefusal('unbound_context')
  const refs = [...new Set([...current.stored, ...(grants.groups ?? [])].map((grant) => grant.reference))]
  const described = asks ? await describeForChange(actor, describer, refs, grants.groups) : undisclosed(refs)
  const decided = await plan(
    runtime.config,
    binding(actor, current),
    current.stored,
    described,
    grants,
    (added) => requireIdentifiedPower(contextFacts(actor, current.context ?? ''), added),
  ).catch(async (error: unknown) => {
    if (!(error instanceof StaleAudience)) throw error
    const audience = await present(runtime, actor, current, described)
    const granted = new Set(audience.groups.map(({ reference }) => reference))
    const added = grants.groups?.find(({ reference }) => !granted.has(reference))?.reference
    const chosen = added === undefined ? undefined : described.get(added)
    const refusal = chosen ? recipientRefusal(actor, current.context, chosen) : null
    throw new StaleAudience<OfferedAudience>(withChoice(audience, described, added, refusal), current.context)
  })
  return { current, described, decided, visibility, namesGroups: asks }
}

// What still opens a document whose inherited access was just turned off, beside its owner and administrators.
export type RemainingAccess = 'public' | 'groups' | 'share_links'
type Written = DelegatedAudience & {
  changed: boolean
  shareLink?: { id: string; url: string }
  remaining?: RemainingAccess[]
}

function remainingAccess({ visibility, stored, shared }: State): RemainingAccess[] {
  const kinds: [RemainingAccess, boolean][] = [
    ['public', visibility === 'public'],
    ['groups', stored.length > 0],
    ['share_links', !!shared],
  ]
  return kinds.flatMap(([kind, held]) => (held ? [kind] : []))
}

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
  { current, described, decided, visibility }: Decision,
): Promise<Written> {
  const db = runtime.env.DB
  const { facts, ensure, instance } = actor.delegated
  const { removed, writes } = decided
  const grantsChanged = removed.length > 0 || writes.length > 0
  const visibilityChanged = visibility !== null && visibility !== current.visibility
  const { inheritsAccess } = change
  const inherited = !!current.inheritsAccess
  const now = Date.now()
  const { id } = current
  const audits: [string, object][] = []
  if (grantsChanged) audits.push(['artefact.audience', auditDetail(decided)])
  if (visibilityChanged) audits.push(['artefact.visibility', { visibility }])
  if (inheritsAccess !== undefined && inheritsAccess !== inherited)
    audits.push(['artefact.inherited_access', { before: inherited, after: inheritsAccess }])
  const prepared = writes.length ? prepareDelegatedGrants(writes) : null
  const link = change.shareLink && (await newShareLink(db, runtime.config, actor, { id, slug }))
  // A change writes the actor's reference, so `ensure` runs first, but only for a change.
  const statements = audits.length || link ? [ensure] : []
  const reviewed = change.from?.links
  if (reviewed !== undefined) statements.push(await reviewedLinksGuard(db, id, reviewed))
  // Before the guard below reads its own `changes()`, against the audience it compares.
  const routes = {
    visibility,
    link: change.shareLink,
    inheritsAccess,
    ...(prepared && { delegatedGroups: { instance, writes: prepared } }),
  }
  const opening = externalOpeningGuard(db, runtime.config, actor, id, routes)
  if (opening) statements.push(opening)
  // Under the rank held before the change, which may lower the actor's own.
  if (link) statements.push(...link.insert)
  statements.push(
    db.prepare(guardSql).bind(
      visibility,
      now,
      id,
      slug,
      actor.id,
      facts,
      current.visibility,
      current.grants,
      audits.length ? 1 : 0,
      inheritsAccess === undefined ? null : Number(inheritsAccess),
      current.inheritsAccess,
      // The link of this same change is already inserted.
      link ? 1 : current.shared,
      change.from?.updatedAt ?? null,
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
    const result = state(updated)
    return {
      ...(await present(runtime, actor, result, described)),
      changed: audits.length > 0 || !!link,
      ...(link && { shareLink: { id: link.id, url: link.url } }),
      ...(inheritsAccess === false && { remaining: remainingAccess(result) }),
    }
  }
  // Refused by the guard: report lost authority or a replaced artefact, else a concurrent change.
  await readState(db, actor, slug, id)
  if (reviewed !== undefined) await reviewedLinksGuard(db, id, reviewed)
  if (link) await requireShareLinkRoom(db, id)
  throw new ArtefactError('conflict', 'Artefact changed')
}
