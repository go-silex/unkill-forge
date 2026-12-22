import { afterEach, describe, expect, it, vi } from 'vitest'
import access from '../docs/proposals/contextual-authority-v2/fixtures/access-and-ownership.json'
import actors from '../docs/proposals/contextual-authority-v2/fixtures/actor-and-failures.json'
import creation from '../docs/proposals/contextual-authority-v2/fixtures/creation.json'
import sharing from '../docs/proposals/contextual-authority-v2/fixtures/sharing.json'
import type { Runtime } from '../src/config'
import type { ContextFacts } from '../src/core/actor-confirmation'
import { type ContextualProjection, contextFacts } from '../src/core/actor-projection'
import type { AuthenticatedCredential, DelegatedActor } from '../src/core/delegated-identity'
import { hashSecret, type Member } from '../src/core/index'
import { McpCredentialRevoked, sessionRuntime } from '../src/core/mcp-authority'
import {
  AuthorityUnavailable,
  type OperationCaller,
  runContextualOperation,
  runOperation,
} from '../src/core/operation'
import { db } from './actor-projection-helpers'
import { audits, runtime, setupDelegatedOperations, signedIn } from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()
afterEach(() => vi.useRealTimers())

type Facts = {
  affiliation: 'internal' | 'external'
  administration: { global: boolean; scopes: string[] }
  groups: string[]
  contexts: ContextFacts[]
}
type Response = { status?: number; body?: { facts?: Facts }; transport?: string; arrives_after_ms?: number }
type Scenario = {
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
const scenarios = [actors, creation, access, sharing].flat() as unknown as Scenario[]
const scenario = (id: string) => {
  const found = scenarios.find((entry) => entry.id === id)
  if (!found) throw new Error(`Unknown scenario ${id}`)
  return found
}
const wireFacts = (id: string) => {
  const facts = scenario(id).wire[0].response.body?.facts
  if (!facts) throw new Error(`Scenario ${id} has no facts`)
  return facts
}

const instance = 'forge-example-v2'
type Sent = { path: string; body: Record<string, unknown> & { operation_id: string; actor: DelegatedActor } }
// A runtime of the fixtures' instance whose application answers through `reply`.
function contextual(reply: (sent: Sent) => object | Promise<object>, from = runtime) {
  const sent: Sent[] = []
  const { authority } = from.config
  if (authority.mode !== 'delegated') throw new Error('Expected a delegated runtime')
  const target: Runtime = {
    ...from,
    config: {
      ...from.config,
      authority: { ...authority, instance },
      authorityChannel: {
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          const call = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
          sent.push(call)
          const { status = 200, body } = (await reply(call)) as { status?: number; body: unknown }
          return new Response(JSON.stringify(body), { status })
        },
      },
    },
  }
  return { target, sent }
}
const answering = (facts: object) => (sent: Sent) => ({ body: { ...sent.body, facts } })

const member: Member = {
  id: 'local',
  kind: 'human',
  name: 'Local',
  email: null,
  role: 'member',
  affiliation: 'internal',
  status: 'active',
}
const human = (subject: string): OperationCaller => ({
  credential: { type: 'session', session: { provider: 'team', subject, member } },
})
const service: OperationCaller = { credential: { type: 'service', subject: 'svc-3001' } }
// The credential Forge would have accepted for the actor of an example.
function callerFor(actor: DelegatedActor): OperationCaller {
  if (actor.kind === 'human') return human(actor.subject)
  if (actor.kind === 'service') return { credential: { type: 'service', subject: actor.subject } }
  const grant = { provider: 'team', subject: actor.represents.subject, grantId: 'grant-1' }
  return { credential: { type: 'oauth', grant } as AuthenticatedCredential }
}
const outcome = (operation: Promise<unknown>) =>
  operation.then(
    () => 'confirmed',
    (error) =>
      error instanceof McpCredentialRevoked
        ? 'revoked'
        : error instanceof AuthorityUnavailable
          ? 'unavailable'
          : `refused: ${error.code}`,
  )
const writes = () =>
  db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'test.write'").first<number>('n')

describe('the adopted examples, played at the operation boundary', () => {
  const files = { actors, creation, access, sharing }

  it('covers every example that contacts the application', () => {
    expect(scenarios).toHaveLength(96)
    expect(scenarios.filter(({ wire }) => !wire.length).map(({ expected }) => expected.audit)).toEqual(
      scenarios.filter(({ wire }) => !wire.length).map(() => []),
    )
  })

  async function play(entry: Scenario) {
    const [exchange] = entry.wire
    const { request, response } = exchange
    const audit = entry.expected.audit[0]
    await db.prepare('DELETE FROM audit_log').run()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    // Forge mints the operation ID and the agent reference, so the example's stand for the real ones.
    // Human and service subjects are the application's own and must arrive unchanged.
    const minted = (sent: Sent) =>
      request.actor.kind === 'agent' ? sent.body.actor.subject : request.actor.subject
    const actual = (value: unknown, sent: Sent) =>
      JSON.parse(
        JSON.stringify(value)
          .replaceAll(request.operation_id, sent.body.operation_id)
          .replaceAll(request.actor.subject, minted(sent)),
      )
    const { target, sent } = contextual(async (call) => {
      await vi.advanceTimersByTimeAsync(response.arrives_after_ms ?? 0)
      if (response.transport) return new Promise<never>(() => {})
      return { status: response.status, body: actual(response.body, call) }
    })
    let seen: ContextualProjection | undefined
    const result = await outcome(
      runContextualOperation(
        target,
        audit.operation,
        audit.context,
        callerFor(request.actor),
        async ({ actor }) => {
          seen = actor
        },
      ),
    )

    expect(sent, entry.id).toHaveLength(1)
    expect(sent[0].path).toBe(exchange.path)
    expect(sent[0].body).toEqual(actual(request, sent[0]))
    // A failure of a later directory exchange belongs to that exchange, not to the actor facts.
    const settledByFacts = ['identity_mismatch', 'ceiling_violation', 'inactive']
    const expected =
      entry.expected.outcome === 'unavailable' && entry.wire.length === 1
        ? 'unavailable'
        : settledByFacts.includes(entry.expected.reason ?? '')
          ? 'refused: forbidden'
          : 'confirmed'
    expect(result, entry.id).toBe(expected)

    vi.useRealTimers()
    const { detail, detail_json } = (await audits())[0]
    expect(detail).toMatchObject({
      contract_version: '2',
      operation: audit.operation,
      context: audit.context,
    })
    expect(detail_json).not.toMatch(/receive_internal|affiliation|"groups"|"contexts"/)
    if (expected !== 'confirmed') {
      expect(seen).toBeUndefined()
      expect(detail).toMatchObject({ outcome: audit.outcome, directory: audit.directory })
      return
    }
    const facts = response.body?.facts as Facts
    expect(seen).toMatchObject({
      instance,
      affiliation: facts.affiliation,
      admin: facts.administration.global,
    })
    expect(seen?.groups).toEqual([...facts.groups].sort())
    expect(new Set(seen?.contexts)).toEqual(new Set(facts.contexts))
  }

  it.each(Object.entries(files))('%s', async (_, entries) => {
    for (const entry of entries as unknown as Scenario[]) if (entry.wire.length) await play(entry)
  })
})

describe('the facts of one selected context', () => {
  const project = async (facts: object, caller = human('user-2001')) => {
    const { target } = contextual(answering(facts))
    return runContextualOperation(target, 'artefact.read', null, caller, async ({ actor }) => actor)
  }

  it('never lends the powers of one context to another, whatever else the actor holds', async () => {
    const [a, b] = wireFacts('CTX-A01').contexts
    const powerful = { ...a, open_anonymous: true }
    const attached = { ...b, receive_internal: false }
    const actor = await project({
      ...wireFacts('CTX-A01'),
      administration: { global: true, scopes: [b.ref, 'ctx-elsewhere'] },
      groups: [b.ref, 'ctx-elsewhere'],
      contexts: [attached, powerful],
    })
    expect(contextFacts(actor, a.ref)).toEqual(powerful)
    // Attachment without creation or any other power is present, and is not detachment.
    expect(contextFacts(actor, b.ref)).toEqual(attached)
    expect(contextFacts(actor, 'ctx-elsewhere')).toBeNull()
  })

  it('keeps the five powers independent', async () => {
    const powers = ['create', 'receive_internal', 'target_internal', 'open_identified', 'open_anonymous']
    const none = Object.fromEntries(powers.map((power) => [power, false]))
    const contexts = powers.map((power) => ({
      ref: `ctx-${power}`,
      kind: 'aggregate',
      ...none,
      [power]: true,
    }))
    const actor = await project({ ...wireFacts('CTX-A01'), contexts })
    for (const context of contexts) expect(contextFacts(actor, context.ref)).toEqual(context)
  })

  it('projects the same facts whatever the order of the answer', async () => {
    const facts = { ...wireFacts('CTX-A01'), groups: ['grp-b', 'grp-a', 'grp-b'] }
    const reversed = { ...facts, groups: ['grp-a', 'grp-b'], contexts: facts.contexts.toReversed() }
    const [one, two] = [await project(facts), await project(reversed)]
    expect({ ...one, ensure: null }).toEqual({ ...two, ensure: null })
  })
})

describe('contextual facts validation', () => {
  const base = wireFacts('CTX-A01')
  const [context] = base.contexts
  const quiet: ContextFacts = {
    ref: 'ctx-unit-a',
    kind: 'unit',
    create: false,
    receive_internal: false,
    target_internal: false,
    open_identified: false,
    open_anonymous: false,
  }
  const run = (facts: object, caller = human('user-2001')) =>
    outcome(
      runContextualOperation(
        contextual(answering(facts)).target,
        'artefact.read',
        null,
        caller,
        async () => {},
      ),
    )
  const many = (count: number) => Array.from({ length: count }, (_, at) => ({ ...context, ref: `ctx-${at}` }))
  const without = (key: string) =>
    Object.fromEntries(Object.entries(context).filter(([name]) => name !== key))

  it('accepts complete sets within the bounds', async () => {
    const sets: [string, object][] = [
      ['no context', []],
      ['100 contexts', many(100)],
      ['a reference of 128 characters', [{ ...context, ref: `!${'~'.repeat(127)}` }]],
    ]
    for (const [name, contexts] of sets) expect(await run({ ...base, contexts }), name).toBe('confirmed')
  })

  it('treats an invalid set as unavailable, never as detachment', async () => {
    const invalid: [string, object][] = [
      ['101 contexts', { ...base, contexts: many(101) }],
      ['an empty reference', { ...base, contexts: [{ ...context, ref: '' }] }],
      ['a reference of 129 characters', { ...base, contexts: [{ ...context, ref: 'c'.repeat(129) }] }],
      ['a reference with a space', { ...base, contexts: [{ ...context, ref: 'ctx a' }] }],
      ['a reference with a trailing newline', { ...base, contexts: [{ ...context, ref: 'ctx-a\n' }] }],
      ['a reference outside ASCII', { ...base, contexts: [{ ...context, ref: 'ctx-é' }] }],
      [
        'one reference as a unit and an aggregate',
        { ...base, contexts: [context, { ...quiet, ref: context.ref, kind: 'aggregate' }] },
      ],
      ['an unknown kind', { ...base, contexts: [{ ...context, kind: 'region' }] }],
      ['a power that is not a boolean', { ...base, contexts: [{ ...context, create: 'true' }] }],
      ['a legacy fact inside a context', { ...base, contexts: [{ ...context, external_sharing: true }] }],
      ['no context list', { ...base, contexts: undefined }],
      ['a null legacy fact', { ...base, external_sharing: null }],
      ['a disabled legacy fact', { ...base, external_sharing: false }],
      ...Object.keys(context).map((key): [string, object] => [
        `a context without ${key}`,
        { ...base, contexts: [without(key)] },
      ]),
    ]
    for (const [name, facts] of invalid) expect(await run(facts), name).toBe('unavailable')
  })

  const powers = ['create', 'target_internal', 'open_identified', 'open_anonymous'] as const
  const external = { ...base, affiliation: 'external', contexts: [quiet] }
  const holding = (power: string) => [quiet, { ...quiet, ref: 'ctx-unit-b', [power]: true }]
  const admin = [
    { global: true, scopes: [] },
    { global: false, scopes: ['grp-team-a1'] },
  ]
  it('holds an external person, and their agent, to attachment alone', async () => {
    const agent = callerFor(scenario('CTX-A02').wire[0].request.actor)
    for (const caller of [human('user-2001'), agent]) {
      expect(await run(external, caller)).toBe('confirmed')
      for (const power of [...powers, 'receive_internal'])
        expect(await run({ ...external, contexts: holding(power) }, caller)).toBe('refused: forbidden')
      for (const administration of admin)
        expect(await run({ ...external, administration }, caller)).toBe('refused: forbidden')
    }
  })

  it('holds a service to attachment and the internal collection', async () => {
    expect(await run({ ...base, contexts: holding('receive_internal') }, service)).toBe('confirmed')
    for (const power of powers)
      expect(await run({ ...base, contexts: holding(power) }, service)).toBe('refused: forbidden')
    for (const administration of admin)
      expect(await run({ ...base, contexts: [quiet], administration }, service)).toBe('refused: forbidden')
  })
})

describe('a live session under contract version 2', () => {
  const cookie = 'cookie-avery'
  // The session guard of a Manage request, and a write that needs the creation power of context A.
  async function live(reply: (sent: Sent) => object | Promise<object>) {
    const guarded = sessionRuntime(runtime, { idHash: await hashSecret(cookie) } as never)
    const { target, sent } = contextual(reply, guarded)
    const create = () =>
      outcome(
        runContextualOperation(
          target,
          'artefact.create',
          'ctx-unit-a',
          human('user-2001'),
          async ({ actor }) => {
            if (!contextFacts(actor, 'ctx-unit-a')?.create) return 'no power'
            await target.env.DB.prepare(
              "INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json) VALUES (?, 1, NULL, 'test.write', NULL, '{}')",
            )
              .bind(crypto.randomUUID())
              .run()
          },
        ),
      )
    return { create, sent }
  }
  const [a, b] = wireFacts('CTX-A01').contexts

  it('reads each withdrawal and failure afresh, without earlier facts, a write or a retry', async () => {
    await signedIn('avery', 'user-2001')
    const facts = wireFacts('CTX-A01')
    const complete = (contexts: object[]) => answering({ ...facts, contexts })
    const error = { class: 'identity_mismatch' }
    const later: [string, string, (sent: Sent) => object][] = [
      ['creation withdrawn, attachment kept', 'confirmed', complete([{ ...a, create: false }, b])],
      ['the whole context withdrawn', 'confirmed', complete([b])],
      ['an unavailable application', 'unavailable', () => ({ status: 503, body: {} })],
      [
        'a version 1 answer',
        'unavailable',
        ({ body }) => ({ body: { ...body, contract_version: '1', facts } }),
      ],
      ['a conflicting context', 'unavailable', complete([a, { ...a, create: false }])],
      ['a mismatch', 'refused: forbidden', ({ body }) => ({ status: 403, body: { ...body, error } })],
      [
        'a mismatch beside facts',
        'unavailable',
        ({ body }) => ({ status: 403, body: { ...body, error, facts } }),
      ],
      ['facts beside an error', 'unavailable', ({ body }) => ({ body: { ...body, error, facts } })],
    ]
    let reply: (sent: Sent) => object
    const { create, sent } = await live((call) => reply(call))
    // Each follows an operation that the same session was allowed to write with.
    for (const [index, [name, expected, answer]] of later.entries()) {
      reply = complete([a, b])
      expect(await create(), name).toBe('confirmed')
      expect(await writes(), name).toBe(index + 1)
      reply = answer
      expect(await create(), name).toBe(expected)
      expect(await writes(), name).toBe(index + 1)
    }

    // One actor lookup per attempt, each a new operation, and never a version 1 query.
    const attempts = 2 * later.length
    expect(sent.map(({ path }) => path)).toEqual(Array(attempts).fill('/forge-authority/v2/actor'))
    expect(new Set(sent.map(({ body }) => body.operation_id)).size).toBe(attempts)
  })

  it('refuses a session ended while the application answers, before anything is written', async () => {
    await signedIn('avery', 'user-2001')
    const { create } = await live(async (call) => {
      await db.prepare('DELETE FROM sessions').run()
      return answering(wireFacts('CTX-A01'))(call)
    })
    expect(await create()).toBe('revoked')
    expect(await writes()).toBe(0)
  })

  it('refuses a bearer credential that ends during the lookup', async () => {
    const run = vi.fn()
    const { target } = contextual(answering(wireFacts('CTX-A03')))
    const ended = { ...service, live: () => false }
    expect(await outcome(runContextualOperation(target, 'artefact.read', null, ended, run))).toBe('revoked')
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses a foreign credential before any lookup', async () => {
    const { target, sent } = contextual(answering(wireFacts('CTX-A01')))
    const session = { provider: 'elsewhere', subject: 'user-2001', member }
    const foreign: OperationCaller = { credential: { type: 'session', session } }
    expect(
      await outcome(runContextualOperation(target, 'artefact.read', null, foreign, async () => {})),
    ).toBe('refused: forbidden')
    expect(sent).toEqual([])
  })
})

it('keeps a version 1 operation unavailable when the application answers in version 2', async () => {
  const facts = { ...wireFacts('CTX-A01'), external_sharing: true }
  const { target, sent } = contextual((call) => ({ body: { ...call.body, contract_version: '2', facts } }))
  expect(await outcome(runOperation(target, 'artefact.read', human('user-2001'), async () => {}))).toBe(
    'unavailable',
  )
  expect(sent.map(({ path }) => path)).toEqual(['/forge-authority/v1/actor'])
})
