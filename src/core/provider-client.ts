import { repeatsJsonKey } from '../json-keys'
import {
  type ActorQuery,
  actorQuery,
  type Confirmation,
  type ContextualActorQuery,
  type ContextualConfirmation,
  type ContextualFacts,
  type ContextualQuery,
  type ContextualVersion,
  type ContractVersion,
  confirmActor,
  confirmContextualActor,
  confirmedRecipient,
  type Description,
  describedGroups,
  foundGroups,
  foundRecipients,
  type ProviderAnswer,
  type RecipientPage,
  type RecipientVerdict,
  type SearchPage,
} from './actor-confirmation'
import { maxGroupGrants } from './artefact-grants'
import type { BoundActor } from './delegated-identity'
import {
  describedSubjects,
  foundSubjects,
  type SubjectDescription,
  type SubjectPair,
} from './subject-confirmation'

// The fixed endpoints on the application origin (ADR-0002 §2, §3).
export const actorFactsPath = '/forge-authority/v1/actor'
export const groupsPath = '/forge-authority/v1/groups'
const recipientsPath = '/forge-authority/v1/recipients'
// Contract version 2 (docs/proposals/contextual-authority-v2 §5) and version 3, each on its own paths.
const contextualPath = (version: ContextualVersion, name: 'actor' | 'groups' | 'subjects') =>
  `/forge-authority/v${version}/${name}`
// One deadline per call, covering the response body.
export const providerDeadlineMs = 2000
export const searchPageSize = 20
// An audience change describes at most every existing grant and every requested one.
export const maxDescribedGroups = 2 * maxGroupGrants
export const maxDescribedSubjects = 50

// `channel` is the deployment's one channel to the application: a Workers mTLS certificate binding, which
// presents Forge's client certificate and verifies the application's, or under contract version 3 a Service
// binding to its private entrypoint, where `application` is a logical origin only.
export type Provider = { application: string; channel: Pick<Fetcher, 'fetch'> }

// The group query of a confirmed operation: one search or one description, never both and never
// twice. Its answer names groups; it never grants access.
export type GroupQuery = {
  describe(refs: readonly string[]): Promise<Description>
  search(text: string, cursor?: string): Promise<SearchPage>
}
// The recipient query of an ownership transfer: one search, or the confirmation of one person. It names
// people who may receive the document; it never grants access or the right to transfer.
export type RecipientQuery = {
  search(text: string, cursor?: string): Promise<RecipientPage>
  confirm(subject: string): Promise<RecipientVerdict>
}
// The version 2 query about people, for a transfer or a recovery: who may own a document in a context.
export type SubjectQuery = {
  // The person acting in their own session; nobody for an agent or a service.
  self: string | null
  describe(pairs: readonly SubjectPair[]): Promise<SubjectDescription>
  search(context: string, text: string, cursor?: string): Promise<RecipientPage>
}
export type ActorLookup =
  | Exclude<Confirmation, { outcome: 'confirmed' }>
  | (Extract<Confirmation, { outcome: 'confirmed' }> & { groups: GroupQuery; recipients: RecipientQuery })

// The kind of a version 2 directory exchange, for the operation's audit entry.
export type DirectoryExchange = 'groups.describe' | 'groups.search' | 'subjects.describe' | 'subjects.search'
export type ContextualLookup =
  | Exclude<ContextualConfirmation, { outcome: 'confirmed' }>
  | (Extract<ContextualConfirmation, { outcome: 'confirmed' }> & {
      // The group query in one context. `sent` learns the exchange as it leaves, whatever its answer.
      groupsIn(context: string, sent: (exchange: DirectoryExchange) => void): GroupQuery
      subjects(sent: (exchange: DirectoryExchange) => void): SubjectQuery
    })

const failure = { failure: true } as const

// One attempt: no retry, redirect, cache or fallback. A timeout, a transport or mutual-authentication
// failure, a body that is not JSON or an answer after the deadline is a failure. The timer ends an
// unfinished exchange; the elapsed time decides a completed one, even while the timer is still
// queued. A Worker's clock advances only at I/O, so the check sees the time the body arrived.
async function post(
  { application, channel }: Provider,
  path: string,
  payload: ActorQuery<ContractVersion> & Record<string, unknown>,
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
    const text = await response.text()
    const body = JSON.parse(text)
    // Under contract version 3 a repeated field, such as a rank given twice, makes the answer unusable.
    if (payload.contract_version === '3' && repeatsJsonKey(text)) return failure
    return Date.now() - start > providerDeadlineMs ? failure : { status: response.status, body }
  })().catch(() => failure)
  try {
    return await Promise.race([exchange, deadline.promise])
  } finally {
    clearTimeout(timer)
  }
}

// After its actor lookup, an operation makes at most one more call: about groups or about people.
function single() {
  let used = false
  return () => {
    if (used) throw new Error('An operation makes at most one group or recipient query')
    used = true
  }
}

function groupQuery(
  provider: Provider,
  path: string,
  query: ActorQuery | ContextualQuery,
  once: (exchange: DirectoryExchange) => void,
): GroupQuery {
  return {
    async describe(requested) {
      const refs = [...new Set(requested)]
      if (!refs.length || refs.length > maxDescribedGroups)
        throw new RangeError(`Describe 1 to ${maxDescribedGroups} group references`)
      once('groups.describe')
      return describedGroups(query, refs, await post(provider, path, { ...query, describe: refs }))
    },
    async search(text, cursor) {
      once('groups.search')
      const search = { text, limit: searchPageSize, ...(cursor !== undefined && { cursor }) }
      return foundGroups(query, searchPageSize, await post(provider, path, { ...query, search }))
    },
  }
}

function secondQueries(provider: Provider, query: ActorQuery) {
  const once = single()
  const groups = groupQuery(provider, groupsPath, query, once)
  const recipients: RecipientQuery = {
    async search(text, cursor) {
      once()
      const search = { text, limit: searchPageSize, ...(cursor !== undefined && { cursor }) }
      return foundRecipients(
        query,
        searchPageSize,
        await post(provider, recipientsPath, { ...query, search }),
      )
    },
    async confirm(subject) {
      once()
      return confirmedRecipient(
        query,
        subject,
        await post(provider, recipientsPath, { ...query, confirm: subject }),
      )
    },
  }
  return { groups, recipients }
}

function subjectQuery(
  provider: Provider,
  query: ContextualActorQuery,
  facts: ContextualFacts,
  once: (exchange: DirectoryExchange) => void,
): SubjectQuery {
  const subjectsPath = contextualPath(query.contract_version, 'subjects')
  return {
    self: query.actor.kind === 'human' ? query.actor.subject : null,
    async describe(pairs) {
      if (!pairs.length || pairs.length > maxDescribedSubjects)
        throw new RangeError(`Describe 1 to ${maxDescribedSubjects} people`)
      once('subjects.describe')
      const describe = pairs.map(({ subject, context }) => ({ kind: 'human', subject, context }))
      const answer = await post(provider, subjectsPath, { ...query, describe })
      return describedSubjects(query, pairs, facts, answer)
    },
    async search(context, text, cursor) {
      once('subjects.search')
      const search = { text, limit: searchPageSize, ...(cursor !== undefined && { cursor }) }
      const asked = { ...query, context }
      return foundSubjects(asked, searchPageSize, await post(provider, subjectsPath, { ...asked, search }))
    },
  }
}

// One actor lookup for one protected operation. Every call is a new operation with a new ID, so no
// answer is ever reused; a second query is possible only once the actor is confirmed. The ID is
// returned for the operation's audit entry.
export async function lookupOperation(
  provider: Provider,
  bound: BoundActor,
): Promise<{ operationId: string; lookup: ActorLookup }> {
  const query = actorQuery(bound)
  const confirmation = confirmActor(query, await post(provider, actorFactsPath, query))
  const lookup =
    confirmation.outcome === 'confirmed'
      ? { ...confirmation, ...secondQueries(provider, query) }
      : confirmation
  return { operationId: query.operation_id, lookup }
}

// The same single lookup under a contextual version, whose answer covers every context at once. At most one
// query may follow, of groups or of people, whatever the context.
export async function lookupContextualOperation(
  provider: Provider,
  bound: BoundActor,
  version: ContextualVersion,
): Promise<{ operationId: string; lookup: ContextualLookup }> {
  const query = actorQuery(bound, version)
  const confirmation = confirmContextualActor(
    query,
    await post(provider, contextualPath(version, 'actor'), query),
  )
  if (confirmation.outcome !== 'confirmed') return { operationId: query.operation_id, lookup: confirmation }
  const once = single()
  type Sent = (exchange: DirectoryExchange) => void
  const reported = (sent: Sent) => (exchange: DirectoryExchange) => {
    once()
    sent(exchange)
  }
  const groupsIn = (context: string, sent: Sent) =>
    groupQuery(provider, contextualPath(version, 'groups'), { ...query, context }, reported(sent))
  const subjects = (sent: Sent) => subjectQuery(provider, query, confirmation.facts, reported(sent))
  return { operationId: query.operation_id, lookup: { ...confirmation, groupsIn, subjects } }
}

export async function lookupActor(provider: Provider, bound: BoundActor): Promise<ActorLookup> {
  return (await lookupOperation(provider, bound)).lookup
}
