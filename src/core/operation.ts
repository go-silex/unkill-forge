import type { Runtime } from '../config'
import type { ContractVersion } from './actor-confirmation'
import {
  type Actor,
  type ContextualProjection,
  projectContextualActor,
  projectDelegatedActor,
} from './actor-projection'
import { ArtefactError } from './artefact-error'
import { arrivalId } from './artefact-head'
import { type DocumentName, documentContext } from './creation-context'
import {
  type AuthenticatedCredential,
  auditAttribution,
  type BoundActor,
  bindIdentity,
} from './delegated-identity'
import { type Member, randomSecret } from './index'
import { McpCredentialRevoked } from './mcp-authority'
import { outcomeOf, record } from './operation-audit'
import {
  type ActorLookup,
  type ContextualLookup,
  type DirectoryExchange,
  type GroupQuery,
  lookupContextualOperation,
  lookupOperation,
  type Provider,
  type RecipientQuery,
  type SubjectQuery,
} from './provider-client'

// The trusted caller of one protected operation, as Forge's authentication accepted it. Standalone
// decides with the local member; delegated mode binds the credential and ignores the member's
// status, role and affiliation. A service has no local member. `live` answers whether a bearer token
// that no database guard covers is still unexpired and unrevoked.
export type OperationCaller = {
  credential: AuthenticatedCredential
  member?: Member
  live?: () => boolean | Promise<boolean>
}
// What every document decision of the operation sees. After a delegated confirmation only: `groups`
// and `recipients`, of which one operation uses at most one, once, and `operationId`, the ID of its
// lookup.
export type OperationContext = {
  actor: Actor
  groups: GroupQuery | null
  recipients?: RecipientQuery
  operationId?: string
  // Contextual versions only, for an ownership transfer: its query about people, and the stored context of
  // the document the operation named when it was opened.
  subjects?: SubjectQuery
  context?: string | null
}
// What an operation under a contextual version sees. It concerns one context at most: the one it was opened
// with, or the one `bindContext` sets once the facts are known, such as the context of a creation.
// `groups` always asks about that context, and the audit entry names it. Binding checks no power, and
// another context than the bound one is a programming error. `subjects` asks about people instead, in the
// contexts it is given: one operation uses one of the two, once.
export type ContextualOperation = {
  actor: ContextualProjection
  operationId: string
  bindContext: (ref: string) => void
  groups: GroupQuery
  subjects: SubjectQuery
}
// A temporary refusal: HTTP answers 503 with Retry-After, MCP a retryable error. Nothing was written.
export class AuthorityUnavailable extends Error {
  constructor() {
    super('Authority is temporarily unavailable')
  }
}

const noAccess = 'This identity has no access'

type DocumentRun<T> = (context: OperationContext, expectedId: string) => Promise<T>

// Opens an operation that names its document by slug alone: reads the ID the slug names now and returns
// the function that runs the operation with it. The core decides with that ID, next to the caller's
// rights. Open as soon as the slug is known and the caller admitted, before waiting for anything else,
// such as a request body: a document that takes the slug later is never the target.
export async function openDocumentOperation(
  runtime: Runtime,
  operation: string,
  caller: OperationCaller,
  slug: string,
) {
  const expectedId = await arrivalId(runtime.env.DB, slug)
  return <T>(run: DocumentRun<T>): Promise<T> =>
    runOperation(runtime, operation, caller, (context) => run(context, expectedId), { id: expectedId })
}

// Opens and runs at once.
export async function runDocumentOperation<T>(
  runtime: Runtime,
  operation: string,
  caller: OperationCaller,
  slug: string,
  run: DocumentRun<T>,
): Promise<T> {
  const start = await openDocumentOperation(runtime, operation, caller, slug)
  return start(run)
}

// The lifetime of one protected operation: a Manage request or catalogue page, or one MCP tool call.
// Delegated, it binds the credential, makes one fresh lookup through the configured channel,
// projects the confirmed facts and records the outcome; no answer is cached, replayed or replaced
// by local rights. Standalone keeps the local member and records nothing. A contextual version records the
// stored context of the document it is `about`, if any.
export async function runOperation<T>(
  runtime: Runtime,
  operation: string,
  caller: OperationCaller,
  run: (context: OperationContext) => Promise<T>,
  about?: DocumentName,
): Promise<T> {
  if (runtime.config.authority.mode !== 'delegated') {
    if (!caller.member) throw new Error('A standalone operation runs as its local member')
    return run({ actor: caller.member, groups: null })
  }
  if (runtime.config.contractVersion !== '1') {
    // Only an audience change that names groups and a restore from trash ask about groups, in the context of
    // their document; a transfer asks about people (contextual-authority-v2 §9).
    const context = about ? await documentContext(runtime, about) : null
    return runContextualOperation(
      runtime,
      operation,
      context,
      caller,
      ({ actor, groups, operationId, subjects }) => run({ actor, groups, operationId, subjects, context }),
    )
  }
  const contract = { audit: { contract_version: '1' as const }, lookup: lookupOperation }
  return runDelegated<Settled<ActorLookup>, T>(runtime, operation, caller, contract, async (confirmed) => {
    const { bound, lookup, operationId, stillValid } = confirmed
    const actor = await projectDelegatedActor(runtime.env.DB, bound, lookup)
    if (!actor) throw new ArtefactError('forbidden', noAccess)
    const { groups: query, recipients: people } = lookup
    const groups: GroupQuery = {
      describe: async (refs) => stillValid(await query.describe(refs)),
      search: async (text, cursor) => stillValid(await query.search(text, cursor)),
    }
    const recipients: RecipientQuery = {
      search: async (text, cursor) => stillValid(await people.search(text, cursor)),
      confirm: async (subject) => stillValid(await people.confirm(subject)),
    }
    return run({ actor, groups, recipients, operationId })
  })
}

// One protected operation under the configured contextual version (docs/proposals/contextual-authority-v2),
// which alone decides the paths, the facts and the audit entry: nothing falls back to another. `context` is
// the context of the document the operation names, or `null` when none applies or the operation has yet to
// resolve it; it neither selects nor grants a power.
export async function runContextualOperation<T>(
  runtime: Runtime,
  operation: string,
  context: string | null,
  caller: OperationCaller,
  run: (operation: ContextualOperation) => Promise<T>,
): Promise<T> {
  const { contractVersion: version } = runtime.config
  if (version === '1') throw new Error('A contextual operation requires a contextual contract version')
  // Read when the entry is recorded, so it names what the operation bound and sent.
  const audit: LookupAudit & { context: string | null } = {
    contract_version: version,
    context,
    directory: null,
  }
  // `outage`: the group directory failed to answer. The operation, if it then fails, is recorded so, whatever
  // refusal its caller is given.
  const contract = {
    audit,
    lookup: (provider: Provider, bound: BoundActor) => lookupContextualOperation(provider, bound, version),
    outage: false,
  }
  const bindContext = (ref: string) => {
    if (audit.context !== null && audit.context !== ref)
      throw new Error('An operation concerns one context only')
    audit.context = ref
  }
  return runDelegated<Settled<ContextualLookup>, T>(
    runtime,
    operation,
    caller,
    contract,
    async (confirmed) => {
      const { bound, lookup, operationId, stillValid } = confirmed
      const actor = await projectContextualActor(runtime.env.DB, bound, lookup, version)
      if (!actor) throw new ArtefactError('forbidden', noAccess)
      const sent = (exchange: DirectoryExchange) => {
        audit.directory = exchange
      }
      const inContext = () => {
        if (audit.context === null) throw new Error('A group query needs the context of its operation')
        return lookup.groupsIn(audit.context, sent)
      }
      const answered = async <A extends { outcome: string }>(answer: A) => {
        await stillValid(answer)
        if (answer.outcome === 'unavailable') contract.outage = true
        return answer
      }
      const groups: GroupQuery = {
        describe: async (refs) => answered(await inContext().describe(refs)),
        search: async (text, cursor) => answered(await inContext().search(text, cursor)),
      }
      const people = lookup.subjects(sent)
      const subjects: SubjectQuery = {
        self: people.self,
        describe: async (pairs) => stillValid(await people.describe(pairs)),
        search: async (ref, text, cursor) => stillValid(await people.search(ref, text, cursor)),
      }
      return run({ actor, operationId, bindContext, groups, subjects })
    },
  )
}

type LookupAudit = {
  contract_version: ContractVersion
  context?: string | null
  directory?: DirectoryExchange | null
}
type Settled<Lookup> = Extract<Lookup, { outcome: 'confirmed' }>
type Refusal = { outcome: 'unavailable' } | { outcome: 'refused'; reason: string }
type Confirmed<L> = {
  bound: BoundActor
  lookup: L
  operationId: string
  stillValid: <A>(answer: A) => Promise<A>
}

// The lifecycle every contract version shares: binding, one lookup, credential checks and audit.
async function runDelegated<L extends { outcome: 'confirmed' }, T>(
  runtime: Runtime,
  operation: string,
  caller: OperationCaller,
  contract: {
    audit: LookupAudit
    lookup: (provider: Provider, bound: BoundActor) => Promise<{ operationId: string; lookup: L | Refusal }>
    outage?: boolean
  },
  run: (confirmed: Confirmed<L>) => Promise<T>,
): Promise<T> {
  const { authority, authorityChannel } = runtime.config
  const db = runtime.env.DB
  if (authority.mode !== 'delegated' || !authorityChannel)
    throw new Error('Delegated authority requires its channel')
  const binding = await bindIdentity(db, authority, caller.credential)
  if ('refused' in binding) {
    const subject = { instance: authority.instance }
    const entry = { operation_id: `op-${randomSecret()}`, subject, ...contract.audit }
    await record(db, Date.now(), entry, operation, 'unbound', 'denied')
    throw new ArtefactError('forbidden', noAccess)
  }
  const { bound } = binding
  const provider = { application: authority.application, channel: authorityChannel }
  const { operationId, lookup } = await contract.lookup(provider, bound)
  const at = Date.now()
  const entry = () => ({ operation_id: operationId, ...auditAttribution(bound), ...contract.audit })
  if (lookup.outcome === 'unavailable') {
    await record(db, at, entry(), operation, 'unavailable', 'unavailable')
    throw new AuthorityUnavailable()
  }
  if (lookup.outcome !== 'confirmed') {
    // Only an identity mismatch refuses the identity; inactive or otherwise unusable facts were
    // confirmed and deny the operation.
    const mismatch = lookup.outcome === 'refused' && lookup.reason === 'identity_mismatch'
    await record(db, at, entry(), operation, mismatch ? 'refused' : 'confirmed', 'denied')
    throw new ArtefactError('forbidden', noAccess)
  }
  // After each answer of the application, a credential ended while Forge waited is refused before
  // anything is read, shown or written. Any statement of a guarded database checks what it guards.
  const { live } = caller
  const stillValid = async <A>(answer: A): Promise<A> => {
    await db.prepare('SELECT 1').first()
    if (live && !(await live())) throw new McpCredentialRevoked()
    return answer
  }
  let result: T
  try {
    await stillValid(null)
    result = await run({ bound, lookup, operationId, stillValid })
  } catch (error) {
    const outcome = contract.outage ? 'unavailable' : outcomeOf(error, contract.audit.contract_version)
    await record(db, at, entry(), operation, 'confirmed', outcome)
    throw error
  }
  // The operation completed, and its writes, if any, are committed: a failed entry must not report it as
  // a failure to repeat. Its loss is logged under the operation's ID, without identity or facts.
  try {
    await record(db, at, entry(), operation, 'confirmed', 'allowed')
  } catch (error) {
    console.error(
      'Forge lookup audit unavailable',
      operationId,
      error instanceof Error ? error.name : 'unknown',
    )
  }
  return result
}
