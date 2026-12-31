import { expect } from 'vitest'
import access from '../docs/authority-contract/fixtures/access-and-ownership.json'
import actors from '../docs/authority-contract/fixtures/actor-and-failures.json'
import creation from '../docs/authority-contract/fixtures/creation.json'
import sharing from '../docs/authority-contract/fixtures/sharing.json'
import type { ContextFacts } from '../src/core/actor-confirmation'
import type { AuthenticatedCredential, DelegatedActor } from '../src/core/delegated-identity'
import type { Member } from '../src/core/index'
import { McpCredentialRevoked } from '../src/core/mcp-authority'
import { AuthorityUnavailable, type OperationCaller } from '../src/core/operation'
import { admit, audits, inheritedAuthority, runtime } from './delegated-operation-harness'
import { credentialReference } from './oauth-flow'

// The published examples of contract version 3, and a runtime of their instance.
export const files = {
  'actor-and-failures.json': actors,
  'creation.json': creation,
  'access-and-ownership.json': access,
  'sharing.json': sharing,
}
export type Facts = {
  affiliation: 'internal' | 'external'
  administration: { global: boolean; scopes: string[] }
  groups: string[]
  contexts: ContextFacts[]
}
type Response = { status?: number; body?: { facts?: Facts }; transport?: string; arrives_after_ms?: number }
export type Scenario = {
  id: string
  title: string
  wire: {
    path: string
    request: { operation_id: string; actor: DelegatedActor; instance: string }
    response: Response
  }[]
  expected: {
    outcome: string
    reason?: string
    audit: { operation: string; outcome: string; context: string | null; directory: string | null }[]
  }
}
export const scenarios = Object.values(files).flat() as unknown as Scenario[]
export const scenario = (id: string) => {
  const found = scenarios.find((entry) => entry.id === id)
  if (!found) throw new Error(`Unknown scenario ${id}`)
  return found
}
export const wireFacts = (id: string) => {
  const facts = scenario(id).wire[0].response.body?.facts
  if (!facts) throw new Error(`Scenario ${id} has no facts`)
  return facts
}

export const instance = 'forge-example-v3'
export type Sent = {
  path: string
  body: Record<string, unknown> & { operation_id: string; actor: DelegatedActor }
}
// An installation of the fixtures' instance whose application answers through `reply`. The Worker admits it
// from its environment.
export function contextual(
  reply: (sent: Sent) => object | Promise<object>,
  from = runtime,
  authority = inheritedAuthority(instance),
) {
  const sent: Sent[] = []
  const channel = {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const call = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
      sent.push(call)
      const { status = 200, body } = (await reply(call)) as { status?: number; body: unknown }
      return new Response(JSON.stringify(body), { status })
    },
  }
  const env = { ...from.env, AUTHORITY: authority, AUTHORITY_CHANNEL: channel }
  return { target: admit(env), sent }
}
export const answering = (facts: object) => (sent: Sent) => ({ body: { ...sent.body, facts } })

export const member: Member = {
  id: 'local',
  kind: 'human',
  name: 'Local',
  email: null,
  role: 'member',
  affiliation: 'internal',
  status: 'active',
}
export const human = (subject: string): OperationCaller => ({
  credential: { type: 'session', session: { provider: 'team', subject, member } },
})
export const service: OperationCaller = { credential: { type: 'service', subject: 'svc-3001' } }
// The credential Forge would have accepted for the actor of an example.
export function callerFor(actor: DelegatedActor): OperationCaller {
  if (actor.kind === 'human') return human(actor.subject)
  if (actor.kind === 'service') return { credential: { type: 'service', subject: actor.subject } }
  const grant = { provider: 'team', subject: actor.represents.subject, grantId }
  return { credential: { type: 'oauth', grant } as AuthenticatedCredential }
}
const grantId = 'grant-1'
// Who the contract binds to that caller: the person or service of the example, or the agent of the grant.
// Every replay takes its expected actor from here or from a bearer, never from a request Forge sent.
const boundActor = async (actor: DelegatedActor, at: string): Promise<DelegatedActor> =>
  actor.kind === 'agent' ? { ...actor, subject: await credentialReference(at, 'oauth', grantId) } : actor
// A recorded message as it reads for that actor, under the operation ID that Forge's first query chose.
export const recordedFor =
  ({ operation_id, actor }: { operation_id: string; actor: DelegatedActor }, acting: DelegatedActor) =>
  (value: unknown, operationId: string) =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(operation_id, operationId)
        .replaceAll(JSON.stringify(actor), JSON.stringify(acting)),
    )
// How an audit entry of an installation names that actor.
export const audited = (acting: DelegatedActor, at = instance) => ({
  kind: acting.kind,
  subject: {
    instance: at,
    subject: acting.subject,
    ...(acting.kind === 'agent' && { represents: acting.represents.subject }),
  },
})
type Recorded = {
  path: string
  request: { operation_id: string; actor: DelegatedActor; instance: string }
  response: { status?: number; body?: unknown }
}[]
// The application of one example, for the caller above. Forge chooses the operation ID in its first query:
// every later query, every answer and the audit entry must keep it, with the actor of the example.
export async function replayOf(wire: Recorded) {
  const { actor, instance: at } = wire[0].request
  const acting = await boundActor(actor, at)
  const recorded = recordedFor(wire[0].request, acting)
  let operationId = ''
  let answered = 0
  return {
    reply({ path, body }: Sent) {
      operationId ||= body.operation_id
      const exchange = wire[answered++]
      if (exchange?.path !== path) throw new Error(`Unexpected exchange ${path}`)
      return { status: exchange.response.status, body: recorded(exchange.response.body, operationId) }
    },
    // `sent` holds exactly the recorded queries, and the last audit entry is that of the same operation.
    async conforms(sent: Sent[]) {
      const { operation_id } = sent[0].body
      expect(sent).toEqual(wire.map(({ path, request }) => ({ path, body: recorded(request, operation_id) })))
      expect((await audits()).at(-1)?.detail).toMatchObject({ operation_id, ...audited(acting, at) })
    },
  }
}
// What the core decided for the actor of an example, in the evidence of the run: never proof of a client.
export const decision = (task: { meta: object }, { id, expected }: Scenario, observed: object) =>
  Object.assign(task.meta, {
    id,
    channel: 'core decision',
    operation: expected.audit[0].operation,
    expected,
    observed,
  })
export const outcome = (operation: Promise<unknown>) =>
  operation.then(
    () => 'confirmed',
    (error) =>
      error instanceof McpCredentialRevoked
        ? 'revoked'
        : error instanceof AuthorityUnavailable
          ? 'unavailable'
          : `refused: ${error.code}`,
  )
