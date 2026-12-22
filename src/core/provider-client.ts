import {
  type ActorQuery,
  actorQuery,
  type Confirmation,
  type ContextualConfirmation,
  confirmActor,
  confirmContextualActor,
  type Description,
  describedGroups,
  foundGroups,
  type ProviderAnswer,
  type SearchPage,
} from './actor-confirmation'
import { maxGroupGrants } from './artefact-grants'
import type { BoundActor } from './delegated-identity'

// The two fixed endpoints on the application origin (ADR-0002 §2, §3).
export const actorFactsPath = '/forge-authority/v1/actor'
export const groupsPath = '/forge-authority/v1/groups'
// Contract version 2 (docs/proposals/contextual-authority-v2 §5).
const contextualActorPath = '/forge-authority/v2/actor'
// One deadline per call, covering the response body.
export const providerDeadlineMs = 2000
export const searchPageSize = 20
// An audience change describes at most every existing grant and every requested one.
export const maxDescribedGroups = 2 * maxGroupGrants

// `channel` is the deployment's mutually authenticated channel to the application, such as a Workers
// mTLS certificate binding; it presents Forge's client certificate and verifies the application's.
export type Provider = { application: string; channel: Pick<Fetcher, 'fetch'> }

// The group query of a confirmed operation: one search or one description, never both and never
// twice. Its answer names groups; it never grants access.
export type GroupQuery = {
  describe(refs: readonly string[]): Promise<Description>
  search(text: string, cursor?: string): Promise<SearchPage>
}
export type ActorLookup =
  | Exclude<Confirmation, { outcome: 'confirmed' }>
  | (Extract<Confirmation, { outcome: 'confirmed' }> & { groups: GroupQuery })

const failure = { failure: true } as const

// One attempt: no retry, redirect, cache or fallback. A timeout, a transport or mutual-authentication
// failure, a body that is not JSON or an answer after the deadline is a failure. The timer ends an
// unfinished exchange; the elapsed time decides a completed one, even while the timer is still
// queued. A Worker's clock advances only at I/O, so the check sees the time the body arrived.
async function post(
  { application, channel }: Provider,
  path: string,
  payload: object,
): Promise<ProviderAnswer> {
  const start = Date.now()
  const abort = new AbortController()
  const deadline = Promise.withResolvers<ProviderAnswer>()
  const timer = setTimeout(() => {
    abort.abort()
    deadline.resolve(failure)
  }, providerDeadlineMs)
  const exchange = (async (): Promise<ProviderAnswer> => {
    const response = await channel.fetch(new URL(path, application), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      cache: 'no-store',
      signal: abort.signal,
    })
    const body = JSON.parse(await response.text())
    return Date.now() - start > providerDeadlineMs ? failure : { status: response.status, body }
  })().catch(() => failure)
  try {
    return await Promise.race([exchange, deadline.promise])
  } finally {
    clearTimeout(timer)
  }
}

function groupQuery(provider: Provider, query: ActorQuery): GroupQuery {
  let used = false
  const once = () => {
    if (used) throw new Error('An operation makes at most one group query')
    used = true
  }
  return {
    async describe(requested) {
      const refs = [...new Set(requested)]
      if (!refs.length || refs.length > maxDescribedGroups)
        throw new RangeError(`Describe 1 to ${maxDescribedGroups} group references`)
      once()
      return describedGroups(query, refs, await post(provider, groupsPath, { ...query, describe: refs }))
    },
    async search(text, cursor) {
      once()
      const search = { text, limit: searchPageSize, ...(cursor !== undefined && { cursor }) }
      return foundGroups(query, searchPageSize, await post(provider, groupsPath, { ...query, search }))
    },
  }
}

// One actor lookup for one protected operation. Every call is a new operation with a new ID, so no
// answer is ever reused; a group query is possible only once the actor is confirmed. The ID is
// returned for the operation's audit entry.
export async function lookupOperation(
  provider: Provider,
  bound: BoundActor,
): Promise<{ operationId: string; lookup: ActorLookup }> {
  const query = actorQuery(bound)
  const confirmation = confirmActor(query, await post(provider, actorFactsPath, query))
  const lookup =
    confirmation.outcome === 'confirmed'
      ? { ...confirmation, groups: groupQuery(provider, query) }
      : confirmation
  return { operationId: query.operation_id, lookup }
}

// The same single lookup under contract version 2, whose answer covers every context at once.
export async function lookupContextualOperation(
  provider: Provider,
  bound: BoundActor,
): Promise<{ operationId: string; lookup: ContextualConfirmation }> {
  const query = actorQuery(bound, '2')
  const lookup = confirmContextualActor(query, await post(provider, contextualActorPath, query))
  return { operationId: query.operation_id, lookup }
}

export async function lookupActor(provider: Provider, bound: BoundActor): Promise<ActorLookup> {
  return (await lookupOperation(provider, bound)).lookup
}
