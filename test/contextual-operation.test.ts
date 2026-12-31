import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../docs/authority-contract/fixtures/manifest.json'
import access2 from '../docs/proposals/contextual-authority-v2/fixtures/access-and-ownership.json'
import actors2 from '../docs/proposals/contextual-authority-v2/fixtures/actor-and-failures.json'
import creation2 from '../docs/proposals/contextual-authority-v2/fixtures/creation.json'
import sharing2 from '../docs/proposals/contextual-authority-v2/fixtures/sharing.json'
import type { ContextFacts } from '../src/core/actor-confirmation'
import { type ContextualProjection, contextFacts } from '../src/core/actor-projection'
import { hashSecret } from '../src/core/index'
import { sessionRuntime } from '../src/core/mcp-authority'
import { type OperationCaller, runContextualOperation } from '../src/core/operation'
import { db } from './actor-projection-helpers'
import {
  answering,
  callerFor,
  contextual,
  type Facts,
  files,
  human,
  instance,
  member,
  outcome,
  replayOf,
  type Scenario,
  type Sent,
  scenario,
  scenarios,
  service,
  wireFacts,
} from './contextual-operation-harness'
import {
  audits,
  contextualAuthority,
  inheritedAuthority,
  runtime,
  setupDelegatedOperations,
  signedIn,
} from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()
afterEach(() => vi.useRealTimers())

const writes = () =>
  db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'test.write'").first<number>('n')

// One example through the operation boundary of an installation of its instance.
async function play(entry: Scenario, version: '2' | '3', authority: (instance: string) => string) {
  const [exchange] = entry.wire
  const { request, response } = exchange
  const audit = entry.expected.audit[0]
  await db.prepare('DELETE FROM audit_log').run()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const replay = await replayOf([exchange])
  const { target, sent } = contextual(
    async (call) => {
      await vi.advanceTimersByTimeAsync(response.arrives_after_ms ?? 0)
      return response.transport ? new Promise<never>(() => {}) : replay.reply(call)
    },
    runtime,
    authority(request.instance),
  )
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

  await replay.conforms(sent)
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
    contract_version: version,
    operation: audit.operation,
    context: audit.context,
  })
  expect(detail_json).not.toMatch(/inherited_rank|receive_internal|affiliation|"groups"|"contexts"/)
  if (expected !== 'confirmed') {
    expect(seen).toBeUndefined()
    expect(detail).toMatchObject({ outcome: audit.outcome, directory: audit.directory })
    return
  }
  const facts = response.body?.facts as Facts
  expect(seen?.delegated).toMatchObject({
    version,
    instance: request.instance,
    affiliation: facts.affiliation,
    admin: facts.administration.global,
  })
  expect(seen?.delegated.groups).toEqual([...facts.groups].sort())
  expect(new Set(seen?.delegated.contexts)).toEqual(new Set(facts.contexts))
}

describe('the published examples, played at the operation boundary', () => {
  it('covers every example that contacts the application', () => {
    expect(scenarios).toHaveLength(manifest.scenario_count)
    expect(manifest.files).toEqual(
      Object.entries(files).map(([path, entries]) => ({ path, scenarios: entries.length })),
    )
    expect(manifest.instance).toBe(instance)
    expect(scenarios.filter(({ wire }) => !wire.length).map(({ expected }) => expected.audit)).toEqual(
      scenarios.filter(({ wire }) => !wire.length).map(() => []),
    )
  })

  it.each(Object.entries(files))('%s', async (_, entries) => {
    for (const entry of entries as unknown as Scenario[])
      if (entry.wire.length) await play(entry, '3', inheritedAuthority)
  })
})

// Contract version 2 stays covered by its unchanged examples until it is deleted, with this block.
describe('the examples of contract version 2, played at the operation boundary', () => {
  it.each(Object.entries({ actors2, creation2, access2, sharing2 }))('%s', async (_, entries) => {
    for (const entry of entries as unknown as Scenario[])
      if (entry.wire.length) await play(entry, '2', contextualAuthority)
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
    const attached = { ...b, inherited_rank: 'none' }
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

  it('keeps the four powers and the inherited rank independent', async () => {
    const powers = ['create', 'target_internal', 'open_identified', 'open_anonymous']
    const none = {
      ...Object.fromEntries(powers.map((power) => [power, false])),
      inherited_rank: 'none',
    }
    const held = [...powers.map((power) => [power, true] as const), ['inherited_rank', 'manager'] as const]
    const contexts = held.map(([name, value]) => ({
      ref: `ctx-${name}`,
      kind: 'aggregate',
      ...none,
      [name]: value,
    }))
    const actor = await project({ ...wireFacts('CTX-A01'), contexts })
    for (const context of contexts) expect(contextFacts(actor, context.ref)).toEqual(context)
  })

  it('projects the same facts whatever the order of the answer', async () => {
    const facts = { ...wireFacts('CTX-A01'), groups: ['grp-b', 'grp-a', 'grp-b'] }
    const reversed = { ...facts, groups: ['grp-a', 'grp-b'], contexts: facts.contexts.toReversed() }
    const [one, two] = [await project(facts), await project(reversed)]
    const { ensure: _one, ...first } = one.delegated
    const { ensure: _two, ...second } = two.delegated
    expect({ ...one, delegated: first }).toEqual({ ...two, delegated: second })
  })
})

describe('contextual facts validation', () => {
  const base = wireFacts('CTX-A01')
  const [context] = base.contexts
  const quiet: ContextFacts = {
    ref: 'ctx-unit-a',
    kind: 'unit',
    create: false,
    inherited_rank: 'none',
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
  const holding = (held: object) => [quiet, { ...quiet, ref: 'ctx-unit-b', ...held }]
  const admin = [
    { global: true, scopes: [] },
    { global: false, scopes: ['grp-team-a1'] },
  ]
  it('holds an external person, and their agent, to attachment alone', async () => {
    const agent = callerFor(scenario('CTX-A02').wire[0].request.actor)
    for (const caller of [human('user-2001'), agent]) {
      expect(await run(external, caller)).toBe('confirmed')
      for (const held of [...powers.map((power) => ({ [power]: true })), { inherited_rank: 'reader' }])
        expect(await run({ ...external, contexts: holding(held) }, caller)).toBe('refused: forbidden')
      for (const administration of admin)
        expect(await run({ ...external, administration }, caller)).toBe('refused: forbidden')
    }
  })

  it('holds a service to attachment and an inherited rank', async () => {
    expect(await run({ ...base, contexts: holding({ inherited_rank: 'manager' }) }, service)).toBe(
      'confirmed',
    )
    for (const power of powers)
      expect(await run({ ...base, contexts: holding({ [power]: true }) }, service)).toBe('refused: forbidden')
    for (const administration of admin)
      expect(await run({ ...base, contexts: [quiet], administration }, service)).toBe('refused: forbidden')
  })
})

describe('a live session', () => {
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
        'an answer in another version',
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

    // One actor lookup per attempt, each a new operation, and no other query.
    const attempts = 2 * later.length
    expect(sent.map(({ path }) => path)).toEqual(Array(attempts).fill('/forge-authority/v3/actor'))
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
