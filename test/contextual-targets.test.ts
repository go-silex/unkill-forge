import { beforeEach, describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { type ContextualProjection, contextFacts, projectDelegatedActor } from '../src/core/actor-projection'
import type { ArtefactAccess } from '../src/core/artefact-access'
import { ArtefactError } from '../src/core/artefact-error'
import { delegatedAudience, setDelegatedAudience } from '../src/core/delegated-audience'
import { type Descriptor, planInitialGrants } from '../src/core/delegated-audience-plan'
import { checkRequestedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import { describeByReference, discoverTargets } from '../src/core/group-query'
import type { Affiliation } from '../src/core/index'
import {
  type ContextualOperation,
  type OperationCaller,
  runContextualOperation,
  runOperation,
} from '../src/core/operation'
import { artefact, bound, confirmation, db, grantReference } from './actor-projection-helpers'
import {
  callerFor,
  contextual,
  human,
  instance,
  outcome,
  type Sent,
  scenario,
  wireFacts,
} from './contextual-operation-harness'
import { audits, environment, racing, runtime, setupDelegatedOperations } from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const groupsPath = '/forge-authority/v2/groups'
const [unitA, unitB] = ['ctx-unit-a', 'ctx-unit-b']

// A synthetic application: whom each group is visible to, and the contexts it may be added in.
type Group = {
  active?: boolean
  affiliation?: Affiliation
  hiddenFrom?: string[]
  eligibleIn?: string[]
}
type Directory = Record<string, Group>
type Reply = (sent: Sent) => object | Promise<object>
function application(directory: Directory, facts: object = wireFacts('CTX-A01')): Reply {
  return ({ path, body }) => {
    if (path !== groupsPath) return { body: { ...body, facts } }
    const { actor, context } = body as unknown as { actor: { subject: string }; context: string }
    const descriptor = (ref: string) => {
      const group = directory[ref]
      const active = group ? (group.active ?? true) : false
      if (!group || group.hiddenFrom?.includes(actor.subject)) return { ref, discoverable: false, active }
      const eligible = active && (group.eligibleIn ?? [unitA]).includes(context)
      const { affiliation = 'internal' } = group
      return { ref, discoverable: true, active, eligible, label: `Label ${ref}`, kind: 'team', affiliation }
    }
    if (body.describe) return { body: { ...body, groups: (body.describe as string[]).map(descriptor) } }
    const groups = Object.keys(directory)
      .map(descriptor)
      .filter(({ discoverable }) => discoverable)
    return { body: { ...body, groups, next_cursor: null } }
  }
}

// The document rank under version 2 is not part of this slice, so a global administrator of the same
// instance stands in for the Manager. The groups and their eligibility come from the version 2 operation.
async function manager(subject: string) {
  const who = bound(subject, 'human', instance)
  const actor = await projectDelegatedActor(
    db,
    who,
    confirmation(who, { administration: { global: true, scopes: [] } }),
  )
  if (!actor) throw new Error('Expected a projected actor')
  return actor
}
type Grant = { reference: string; access: ArtefactAccess }
const reader = (reference: string): Grant => ({ reference, access: 'reader' })

const run = <T>(
  target: Runtime,
  operation: string,
  context: string | null,
  subject: string,
  act: (operation: ContextualOperation) => Promise<T>,
  caller: OperationCaller = human(subject),
) => runContextualOperation(target, operation, context, caller, act)

async function present(reply: Reply, subject: string, slug: string, context = unitA, choice?: string) {
  const { target } = contextual(reply)
  const actor = await manager(subject)
  return run(target, 'artefact.read', context, subject, ({ groups }) =>
    delegatedAudience(target, actor, groups, slug, undefined, choice),
  )
}

// Presents the audience, then changes it in a second operation whose application answers `reply`.
async function change(
  reply: Reply,
  groups: Grant[],
  {
    subject = 'user-2001',
    slug = 'doc',
    context = unitA,
    presented = reply,
    from = undefined as Runtime | undefined,
  } = {},
) {
  const { presentation } = await present(presented, subject, slug, context)
  await db.prepare("DELETE FROM audit_log WHERE action = 'authority.lookup'").run()
  return save(reply, { groups, presentation }, { subject, slug, context, from })
}
async function save(
  reply: Reply,
  input: Parameters<typeof setDelegatedAudience>[4],
  { subject = 'user-2001', slug = 'doc', context = unitA, from = undefined as Runtime | undefined } = {},
) {
  const { target, sent } = contextual(reply, from)
  const actor = await manager(subject)
  let error: unknown
  const result = await outcome(
    run(target, 'artefact.set_audience', context, subject, ({ groups }) =>
      setDelegatedAudience(target, actor, groups, slug, input).catch((reason) => {
        error = reason
        throw reason
      }),
    ),
  )
  return { result, sent, error }
}

const grants = async (id: string) => {
  const { results } = await db
    .prepare(`SELECT delegated_group AS "group", delegated_affiliation AS affiliation, access
      FROM artefact_grants WHERE artefact_id = ? ORDER BY delegated_group`)
    .bind(id)
    .all<{ group: string; affiliation: Affiliation; access: ArtefactAccess }>()
  return results
}
const internalAccess = (id: string) =>
  db.prepare('SELECT internal_access FROM artefacts WHERE id = ?').bind(id).first('internal_access')
const changes = () =>
  db.prepare("SELECT count(*) AS n FROM audit_log WHERE action LIKE 'artefact.%'").first<number>('n')
const lastAudit = async () => {
  const { detail, detail_json } = (await audits()).at(-1) as Awaited<ReturnType<typeof audits>>[number]
  expect(detail_json).not.toMatch(/grp-|Label|eligible|discoverable/)
  const { context, directory, outcome: result } = detail
  return { context, directory, outcome: result }
}

type Example = {
  engine: {
    before: {
      artefacts: {
        id: string
        internal_access: string
        grants: { group: string; affiliation: Affiliation; access: ArtefactAccess }[]
      }[]
    }
    operation: {
      name: string
      input: {
        artefact: string
        text?: string
        internal_access?: 'none'
        groups: { group: string; access: ArtefactAccess }[]
        audience?: { groups: { group: string; access: ArtefactAccess }[] }
        presented: { groups: { group: string }[] }
      }
    }
  }
  expected: {
    outcome: string
    after: 'unchanged' | { internal_access: string; grants: object[] }
    choices: string[]
    unavailable_choices: string[]
    next_cursor: string | null
    audit: { context: string; directory: string | null; outcome: string }[]
  }
}
// One adopted example: its exact answers, and the check that Forge sent exactly its requests.
function example(id: string) {
  const { wire, ...rest } = scenario(id)
  const { engine, expected } = rest as unknown as Example
  const swap = (value: unknown, sent: Sent) =>
    JSON.parse(JSON.stringify(value).replaceAll(wire[0].request.operation_id, sent.body.operation_id))
  const reply: Reply = (sent) => {
    const exchange = wire.find(({ path }) => path === sent.path)
    if (!exchange) throw new Error(`${id} has no exchange at ${sent.path}`)
    return { status: exchange.response.status, body: swap(exchange.response.body, sent) }
  }
  const conforms = (sent: Sent[]) =>
    expect(sent, id).toEqual(wire.map(({ path, request }, at) => ({ path, body: swap(request, sent[at]) })))
  const { context, directory, outcome: result } = expected.audit[0]
  const { actor } = wire[0].request
  return { engine, expected, reply, conforms, audit: { context, directory, outcome: result }, actor }
}

describe('the adopted examples of an audience change, through the real write', () => {
  const played = ['S05', 'S10', 'S11', 'S14', 'S15', 'S26', 'S29', 'S31', 'S33']
  const refusals: Record<string, string> = {
    S11: 'refused: invalid_input',
    S26: 'unavailable',
    S29: 'refused: invalid_input',
    S31: 'refused: conflict',
  }
  it.each(played)('CTX-%s', async (name) => {
    const { engine, expected, reply, conforms, audit, actor } = example(`CTX-${name}`)
    const [before] = engine.before.artefacts
    const { input } = engine.operation
    const id = await artefact({ slug: before.id, internal: before.internal_access })
    const store = (list: typeof before.grants) =>
      Promise.all(
        list.map(({ group, access, affiliation }) =>
          grantReference(id, group, access, affiliation, instance),
        ),
      )
    const shown = new Set(input.presented.groups.map(({ group }) => group))
    await store(before.grants.filter(({ group }) => shown.has(group)))
    const everything = Object.fromEntries(
      before.grants.map(({ group, affiliation }) => [group, { affiliation }]),
    )
    const { presentation } = await present(application(everything), actor.subject, before.id)
    // A grant the example did not present appeared since.
    await store(before.grants.filter(({ group }) => !shown.has(group)))
    const stored = await grants(id)

    const { result, sent } = await save(
      reply,
      {
        groups: input.groups.map(({ group, access }) => ({ reference: group, access })),
        internalAccess: input.internal_access,
        presentation,
      },
      { subject: actor.subject, slug: before.id },
    )

    expect(result).toBe(refusals[name] ?? 'confirmed')
    conforms(sent)
    expect(await lastAudit()).toEqual(audit)
    if (expected.after === 'unchanged') {
      expect(await grants(id)).toEqual(stored)
      expect(await internalAccess(id)).toBe(before.internal_access)
      expect(await changes()).toBe(0)
    } else {
      expect(await grants(id)).toEqual(expected.after.grants)
      expect(await internalAccess(id)).toBe(expected.after.internal_access)
    }
  })
})

describe('the initial grants of a new artefact', () => {
  // The caller resolves the context from the facts, then writes the grants in its own batch.
  async function create(
    reply: Reply,
    requested: Grant[],
    checkPowers: (described: Map<string, Descriptor>) => void = () => {},
  ) {
    const { target, sent } = contextual(reply)
    const id = await artefact()
    const result = await outcome(
      run(target, 'artefact.create', null, 'user-2001', async ({ bindContext, groups }) => {
        bindContext(unitA)
        checkRequestedGrants(requested)
        const refs = requested.map(({ reference }) => reference)
        const described = await describeByReference(groups, refs)
        checkPowers(described)
        const prepared = planInitialGrants(requested, described)
        await db.batch([upsertDelegatedGrants(db, { id, actorId: 'founder', now: 1 }, instance, prepared)])
      }),
    )
    return { id, result, sent }
  }

  it('CTX-C15: grants an eligible team in the context resolved after the facts', async () => {
    const { engine, expected, reply, conforms, audit } = example('CTX-C15')
    const requested = (engine.operation.input.audience?.groups ?? []).map(({ group, access }) => ({
      reference: group,
      access,
    }))
    const { id, result, sent } = await create(reply, requested)
    expect(result).toBe('confirmed')
    conforms(sent)
    expect(await grants(id)).toEqual((expected.after as { grants: object[] }).grants)
    expect(await lastAudit()).toEqual(audit)
  })

  it('refuses any target it may not add, and writes nothing', async () => {
    const directory: Directory = {
      'grp-ok': {},
      'grp-elsewhere': { eligibleIn: [unitB] },
      'grp-archived': { active: false },
      'grp-hidden': { hiddenFrom: ['user-2001'] },
    }
    for (const ref of ['grp-elsewhere', 'grp-archived', 'grp-hidden', 'grp-unknown']) {
      const { id, result } = await create(application(directory), [reader('grp-ok'), reader(ref)])
      expect(result, ref).toBe('refused: invalid_input')
      expect(await grants(id), ref).toEqual([])
      expect(await lastAudit()).toEqual({ context: unitA, directory: 'groups.describe', outcome: 'denied' })
    }
    const editor = await create(application({ 'grp-ext': { affiliation: 'external' } }), [
      { reference: 'grp-ext', access: 'editor' },
    ])
    expect(editor.result).toBe('refused: invalid_input')
    expect(await grants(editor.id)).toEqual([])
  })

  it('lets the caller refuse a missing power before any eligibility, whatever the order', async () => {
    const directory: Directory = {
      'grp-ext': { affiliation: 'external', eligibleIn: [unitB] },
      'grp-int': { eligibleIn: [unitB] },
      'grp-hidden': { affiliation: 'external', hiddenFrom: ['user-2001'] },
    }
    const requested = ['grp-hidden', 'grp-int', 'grp-ext'].map(reader)
    const needsIdentified = (described: Map<string, Descriptor>) => {
      expect(described.get('grp-hidden')).toEqual({ ref: 'grp-hidden', discoverable: false, active: true })
      for (const group of described.values())
        if (group.discoverable && group.affiliation === 'external')
          throw new ArtefactError('forbidden', 'Power missing')
    }
    for (const order of [requested, requested.toReversed()]) {
      const { id, result, sent } = await create(application(directory), order, needsIdentified)
      expect(result).toBe('refused: forbidden')
      expect(sent).toHaveLength(2)
      expect(await grants(id)).toEqual([])
      expect(await lastAudit()).toEqual({ context: unitA, directory: 'groups.describe', outcome: 'denied' })
    }
    // Without a visible external group, no power is missing and the refusal is the neutral one.
    const neutral = await create(application(directory), requested.slice(0, 2), needsIdentified)
    expect(neutral.result).toBe('refused: invalid_input')
  })

  it('asks nothing for no group, a duplicate or more than 50', async () => {
    const many = Array.from({ length: 51 }, (_, at) => reader(`grp-${at}`))
    for (const [requested, expected] of [
      [[], 'confirmed'],
      [[reader('grp-ok'), reader('grp-ok')], 'refused: invalid_input'],
      [many, 'refused: invalid_input'],
    ] as const) {
      const { result, sent } = await create(application({ 'grp-ok': {} }), [...requested])
      expect(result).toBe(expected)
      expect(sent).toHaveLength(1)
      expect((await lastAudit()).directory).toBeNull()
    }
  })
})

describe('finding targets', () => {
  const search = (reply: Reply, subject = 'user-2001', context = unitA, cursor?: string) => {
    const { target, sent } = contextual(reply)
    const page = run(target, 'audience.search_groups', context, subject, (operation) =>
      discoverTargets(operation, 'read', cursor),
    )
    return { page, sent }
  }

  it('CTX-S24 and CTX-S25: lists ineligible groups apart and refuses a page with a hidden one', async () => {
    const listed = example('CTX-S24')
    const { page, sent } = search(listed.reply)
    const { groups, nextCursor } = await page
    listed.conforms(sent)
    const named = (eligible: boolean) =>
      groups.filter((group) => group.eligible === eligible).map(({ reference }) => reference)
    expect(named(true)).toEqual(listed.expected.choices)
    expect(named(false)).toEqual(listed.expected.unavailable_choices)
    expect(nextCursor).toBe(listed.expected.next_cursor)
    expect(await lastAudit()).toEqual(listed.audit)

    const hidden = example('CTX-S25')
    const refused = search(hidden.reply)
    expect(await outcome(refused.page)).toBe('unavailable')
    hidden.conforms(refused.sent)
    expect(await lastAudit()).toEqual(hidden.audit)
  })

  it('makes each page a new operation in the same context, of at most 20 groups', async () => {
    const page =
      (count: number): Reply =>
      (sent) => {
        const directory = Object.fromEntries(Array.from({ length: count }, (_, at) => [`grp-${at}`, {}]))
        return application(directory)(sent)
      }
    const first = search(page(20))
    expect((await first.page).groups).toHaveLength(20)
    const second = search(page(1), 'user-2001', unitA, 'opaque')
    await second.page
    expect(second.sent[1].body).toMatchObject({
      context: unitA,
      search: { text: 'read', limit: 20, cursor: 'opaque' },
    })
    expect(second.sent.map(({ path }) => path)).toEqual(['/forge-authority/v2/actor', groupsPath])
    expect(second.sent[1].body.operation_id).toBe(second.sent[0].body.operation_id)
    expect(second.sent[0].body.operation_id).not.toBe(first.sent[0].body.operation_id)
    expect(await outcome(search(page(21)).page)).toBe('unavailable')
  })

  it('refuses an external actor before asking', async () => {
    const facts = { ...wireFacts('CTX-A01'), affiliation: 'external', contexts: [] }
    const { page, sent } = search(application({}, facts))
    expect(await outcome(page)).toBe('refused: forbidden')
    expect(sent).toHaveLength(1)
  })
})

describe('one group seen by two actors of the same context', () => {
  const directory: Directory = {
    'grp-shared': {},
    'grp-seen': { eligibleIn: [unitB] },
    'grp-partial': { hiddenFrom: ['user-2002'] },
  }
  const list = async (subject: string) => {
    const { target } = contextual(application(directory))
    const { groups } = await run(target, 'audience.search_groups', unitA, subject, (operation) =>
      discoverTargets(operation),
    )
    return groups.map(({ reference, eligible }) => [reference, eligible])
  }

  it('lets one add it and refuses the other exactly like an ineligible group', async () => {
    expect(await list('user-2001')).toEqual([
      ['grp-shared', true],
      ['grp-seen', false],
      ['grp-partial', true],
    ])
    expect(await list('user-2002')).toEqual([
      ['grp-shared', true],
      ['grp-seen', false],
    ])

    const id = await artefact({ slug: 'doc' })
    const refusals = []
    for (const ref of ['grp-partial', 'grp-seen']) {
      const { result, error } = await change(application(directory), [reader(ref)], { subject: 'user-2002' })
      expect(result).toBe('refused: invalid_input')
      expect(await lastAudit()).toEqual({ context: unitA, directory: 'groups.describe', outcome: 'denied' })
      refusals.push(String(error))
    }
    expect(refusals[0]).toBe(refusals[1])
    expect(refusals[0]).not.toMatch(/grp-|Label/)
    expect(await grants(id)).toEqual([])

    expect((await change(application(directory), [reader('grp-partial')])).result).toBe('confirmed')
    expect(await grants(id)).toEqual([{ group: 'grp-partial', affiliation: 'internal', access: 'reader' }])

    // The other actor now holds a hidden grant: a count, which their own change leaves in place.
    const view = await present(application(directory), 'user-2002', 'doc')
    expect(view).toMatchObject({ groups: [], hidden: { active: 1, inactive: 0 } })
    expect(JSON.stringify(view)).not.toMatch(/grp-|Label/)
    const kept = await change(application(directory), [reader('grp-shared')], { subject: 'user-2002' })
    expect(kept.result).toBe('confirmed')
    expect((await grants(id)).map(({ group }) => group)).toEqual(['grp-partial', 'grp-shared'])
  })

  it('offers a saved choice only while it may still be added', async () => {
    await artefact({ slug: 'doc' })
    const choose = (subject: string, ref: string) =>
      present(application(directory), subject, 'doc', unitA, ref)
    expect(await choose('user-2001', 'grp-partial')).toMatchObject({ offered: { reference: 'grp-partial' } })
    for (const [subject, ref] of [
      ['user-2001', 'grp-seen'],
      ['user-2002', 'grp-partial'],
    ]) {
      const view = await choose(subject, ref)
      expect(view.choiceLost).toBe(true)
      expect(JSON.stringify(view)).not.toMatch(/grp-|Label/)
    }
  })
})

describe('one context per operation', () => {
  it('never admits an answer or an eligibility of A for a document of B', async () => {
    const id = await artefact({ slug: 'doc' })
    const inB = { context: unitB }
    const both: Directory = { 'grp-both': { eligibleIn: [unitA, unitB] } }
    // The recipient is known in both contexts, but the application answered about A.
    const answersForA: Reply = async (sent) => {
      const { body } = (await application(both)(sent)) as { body: object }
      return { body: sent.path === groupsPath ? { ...body, context: unitA } : body }
    }
    const crossed = await change(answersForA, [reader('grp-both')], { ...inB, presented: application(both) })
    expect(crossed.result).toBe('unavailable')
    expect(await lastAudit()).toEqual({
      context: unitB,
      directory: 'groups.describe',
      outcome: 'unavailable',
    })
    const onlyA: Directory = { 'grp-both': { eligibleIn: [unitA] } }
    expect((await change(application(onlyA), [reader('grp-both')], inB)).result).toBe(
      'refused: invalid_input',
    )
    expect(await grants(id)).toEqual([])
    const allowed = await change(application(both), [reader('grp-both')], inB)
    expect(allowed.result).toBe('confirmed')
    expect(allowed.sent[1].body.context).toBe(unitB)
    expect(await grants(id)).toHaveLength(1)
  })

  const operate = (context: string | null, act: (operation: ContextualOperation) => Promise<unknown>) => {
    const { target, sent } = contextual(application({ 'grp-a': {} }))
    return { done: run(target, 'artefact.create', context, 'user-2001', act), sent }
  }

  it('binds once, asks only when bound and makes one exchange', async () => {
    const unbound = operate(null, ({ groups }) => groups.search(''))
    await expect(unbound.done).rejects.toThrow('needs the context')
    expect(unbound.sent).toHaveLength(1)
    // A programming error is a failure, not a refusal.
    expect(await lastAudit()).toEqual({ context: null, directory: null, outcome: 'failed' })

    for (const context of [null, unitA])
      await expect(
        operate(context, async ({ bindContext }) => {
          bindContext(unitA)
          bindContext(unitA)
          bindContext(unitB)
        }).done,
      ).rejects.toThrow('one context only')
    expect(await lastAudit()).toEqual({ context: unitA, directory: null, outcome: 'failed' })

    const twice = operate(unitA, async ({ groups }) => {
      await groups.describe(['grp-a'])
      await groups.search('')
    })
    await expect(twice.done).rejects.toThrow('at most one')
    expect(twice.sent).toHaveLength(2)
    expect(await lastAudit()).toMatchObject({ directory: 'groups.describe' })
  })

  it('records the bound context of an operation refused right after', async () => {
    for (const code of ['forbidden', 'invalid_input', 'conflict'] as const) {
      const { done } = operate(null, async ({ bindContext }) => {
        bindContext(unitB)
        throw new ArtefactError(code, 'Refused')
      })
      expect(await outcome(done)).toBe(`refused: ${code}`)
      expect(await lastAudit()).toEqual({ context: unitB, directory: null, outcome: 'denied' })
    }
  })

  it('describes 100 distinct references at most', async () => {
    const refs = (count: number) => Array.from({ length: count }, (_, at) => `grp-${at}`)
    const full = operate(unitA, ({ groups }) => groups.describe([...refs(100), 'grp-0']))
    expect(await full.done).toMatchObject({ outcome: 'described' })
    expect(full.sent[1].body.describe).toEqual(refs(100))
    const over = operate(unitA, ({ groups }) => groups.describe(refs(101)))
    await expect(over.done).rejects.toThrow(RangeError)
    expect(over.sent).toHaveLength(1)
  })
})

describe('an answer that does not settle the groups', () => {
  type Body = Record<string, unknown> & { groups: Record<string, unknown>[] }
  const directory: Directory = { 'grp-a': {}, 'grp-b': {} }
  const altered =
    (alter: (body: Body) => object): Reply =>
    async (sent) => {
      const answer = (await application(directory)(sent)) as { body: Body }
      return sent.path === groupsPath ? alter(answer.body) : answer
    }
  const first = (fields: object) => (body: Body) => ({
    body: { ...body, groups: [{ ...body.groups[0], ...fields }, ...body.groups.slice(1)] },
  })
  const error = { class: 'identity_mismatch' }
  const without = (body: Body, ...keys: string[]) =>
    Object.fromEntries(Object.entries(body).filter(([key]) => !keys.includes(key)))
  const answers: [string, string, (body: Body) => object][] = [
    ['no context', 'unavailable', (body) => ({ body: without(body, 'context') })],
    ['another operation', 'unavailable', (body) => ({ body: { ...body, operation_id: 'op-other' } })],
    [
      'another actor',
      'unavailable',
      (body) => ({ body: { ...body, actor: { kind: 'human', subject: 'x' } } }),
    ],
    ['version 1', 'unavailable', (body) => ({ body: { ...body, contract_version: '1' } })],
    ['a missing descriptor', 'unavailable', (body) => ({ body: { ...body, groups: body.groups.slice(1) } })],
    [
      'a repeated descriptor',
      'unavailable',
      (body) => ({ body: { ...body, groups: [...body.groups, body.groups[0]] } }),
    ],
    ['no eligibility', 'unavailable', first({ eligible: undefined })],
    ['an eligibility that is not a boolean', 'unavailable', first({ eligible: 'true' })],
    ['an inactive eligible group', 'unavailable', first({ active: false })],
    ['a hidden group with its details', 'unavailable', first({ discoverable: false })],
    ['a failure', 'unavailable', (body) => ({ status: 503, body: without(body, 'groups') })],
    [
      'a mismatch without its context',
      'unavailable',
      (body) => ({ status: 403, body: { ...without(body, 'groups', 'context'), error } }),
    ],
    [
      'a mismatch about another context',
      'unavailable',
      (body) => ({ status: 403, body: { ...without(body, 'groups'), context: unitB, error } }),
    ],
    ['a mismatch beside groups', 'unavailable', (body) => ({ status: 403, body: { ...body, error } })],
    [
      'a mismatch',
      'refused: forbidden',
      (body) => ({ status: 403, body: { ...without(body, 'groups'), error } }),
    ],
  ]

  it.each(answers)('%s: %s, nothing written', async (_, expected, alter) => {
    const id = await artefact({ slug: 'doc' })
    const { result } = await change(altered(alter), [reader('grp-a'), reader('grp-b')], {
      presented: application(directory),
    })
    expect(result).toBe(expected)
    expect(await grants(id)).toEqual([])
    expect(await changes()).toBe(0)
    expect(await lastAudit()).toEqual({
      context: unitA,
      directory: 'groups.describe',
      outcome: expected === 'unavailable' ? 'unavailable' : 'denied',
    })
  })

  it('keeps version 1 without eligibility', async () => {
    const facts = { ...wireFacts('CTX-A01'), contexts: undefined, external_sharing: false }
    const group = {
      ref: 'grp-a',
      discoverable: true,
      active: true,
      label: 'A',
      kind: 'team',
      affiliation: 'internal',
    }
    const answered = (extra: object) => {
      const reply = ({ path, body }: Sent) => ({
        body: { ...body, ...(path.endsWith('/groups') ? { groups: [{ ...group, ...extra }] } : { facts }) },
      }))
      const v1 = { ...target, config: { ...target.config, contractVersion: '1' as const } }
      return runOperation(v1, 'artefact.read', human('user-2001'), async ({ groups }) =>
        groups?.describe(['grp-a']),
      )
    }
    expect(await answered({})).toEqual({ outcome: 'described', groups: [group] })
    expect(await answered({ eligible: true })).toEqual({ outcome: 'unavailable' })
  })
})

describe('the write under a description', () => {
  const directory: Directory = { 'grp-a': {}, 'grp-b': {}, 'grp-late': {} }

  it('decides with the eligibility of the writing operation, not an earlier one', async () => {
    const id = await artefact({ slug: 'doc' })
    const withdrawn: Directory = { 'grp-a': { eligibleIn: [] } }
    const { result } = await change(application(withdrawn), [reader('grp-a')], {
      presented: application(directory),
    })
    expect(result).toBe('refused: invalid_input')
    expect(await grants(id)).toEqual([])
  })

  it('refuses the whole change when a grant appears before the batch', async () => {
    const id = await artefact({ slug: 'doc' })
    const from = racing(() => grantReference(id, 'grp-late', 'reader', 'internal', instance))
    const { result } = await change(application(directory), [reader('grp-a')], { from })
    expect(result).toBe('refused: conflict')
    expect((await grants(id)).map(({ group }) => group)).toEqual(['grp-late'])
    expect(await changes()).toBe(0)
    expect(await lastAudit()).toEqual({ context: unitA, directory: 'groups.describe', outcome: 'denied' })
  })

  it('refuses a bearer credential that ends during the group exchange', async () => {
    const id = await artefact({ slug: 'doc' })
    const { target, sent } = contextual(application(directory))
    const actor = await manager('user-2001')
    const caller = { ...human('user-2001'), live: () => sent.length < 2 }
    const write = run(
      target,
      'artefact.set_audience',
      unitA,
      'user-2001',
      ({ groups }) => setDelegatedAudience(target, actor, groups, 'doc', { groups: [reader('grp-a')] }),
      caller,
    )
    expect(await outcome(write)).toBe('revoked')
    expect(await grants(id)).toEqual([])
  })
})

describe('a retained grant', () => {
  const team = 'grp-ext-team'
  let id: string
  beforeEach(async () => {
    id = await artefact({ slug: 'doc', internal: 'reader' })
    await grantReference(id, 'grp-one', 'reader', 'internal', instance)
    await grantReference(id, team, 'reader', 'external', instance)
  })
  // Neither group may be added any more, in this context or any other.
  const closed: Directory = {
    'grp-one': { eligibleIn: [] },
    [team]: { eligibleIn: [], affiliation: 'external' },
    'grp-new': {},
  }

  it('stays, changes role and is removed without new eligibility, but returns only with it', async () => {
    const promote = { reference: 'grp-one', access: 'editor' } as const
    const added = await change(application(closed), [promote, reader(team), reader('grp-new')])
    expect(added.result).toBe('confirmed')
    expect(await grants(id)).toEqual([
      { group: team, affiliation: 'external', access: 'reader' },
      { group: 'grp-new', affiliation: 'internal', access: 'reader' },
      { group: 'grp-one', affiliation: 'internal', access: 'editor' },
    ])
    expect((await change(application(closed), [promote])).result).toBe('confirmed')
    const back = await change(application(closed), [promote, reader(team)])
    expect(back.result).toBe('refused: invalid_input')
    expect((await grants(id)).map(({ group }) => group)).toEqual(['grp-one'])
  })

  it('refuses a new role in an archived group', async () => {
    const archived: Directory = { ...closed, 'grp-one': { active: false } }
    const promote = { reference: 'grp-one', access: 'editor' } as const
    expect((await change(application(archived), [promote, reader(team)])).result).toBe(
      'refused: invalid_input',
    )
    expect((await change(application(archived), [reader('grp-one'), reader(team)])).result).toBe('confirmed')
  })

  // Membership of a group and receipt of the internal collection are two facts of the actor lookup;
  // neither asks the directory, and no change of either touches a stored grant.
  it('CTX-S20 to CTX-S23: serves its members whatever the collection and the author’s assignment', async () => {
    const [member, partner] = ['grp-team-a1', 'grp-ext-reader-a']
    const shared = await artefact({ slug: 'shared', internal: 'editor' })
    await grantReference(shared, member, 'reader', 'internal', instance)
    await grantReference(shared, partner, 'reader', 'external', instance)
    const before = await grants(shared)
    // One lookup of an example's actor: whether they receive the collection, and the stored grants that
    // name a group of their facts. The rank these sources give together is not decided here.
    const look = async (name: string) => {
      const { reply, conforms, audit, actor } = example(name)
      const { target, sent } = contextual(reply)
      const read = (operation: { actor: ContextualProjection }) => Promise.resolve(operation.actor)
      const reader = await run(target, 'artefact.read', unitA, actor.subject, read, callerFor(actor))
      conforms(sent)
      expect(await lastAudit()).toEqual({ ...audit, outcome: 'allowed' })
      const held = (await grants(shared)).filter(
        ({ group, affiliation }) =>
          reader.delegated.groups.includes(group) && affiliation === reader.delegated.affiliation,
      )
      const { subject } = actor
      const attachment = contextFacts(reader, unitA)
      return {
        subject,
        collection: attachment !== null && 'receive_internal' in attachment && attachment.receive_internal,
        held: held.map(({ group }) => group),
      }
    }
    const recipient = 'user-2003'
    const out = { subject: recipient, collection: false, held: [member] }
    const back = { subject: recipient, collection: true, held: [member] }
    // The same recipient, in the collection, out of it and in again, keeps the explicit grant.
    expect(await look('CTX-S22')).toEqual(back)
    expect(await look('CTX-S21')).toEqual(out)
    // Meanwhile the author loses the context, and neither group may be added any more.
    const detached = { ...wireFacts('CTX-A01'), contexts: [] }
    const ineligible: Directory = {
      [member]: { eligibleIn: [] },
      [partner]: { eligibleIn: [], affiliation: 'external' },
    }
    const both = [reader(member), reader(partner)]
    const saved = await change(application(ineligible, detached), both, { slug: 'shared' })
    expect(saved.result).toBe('confirmed')
    expect(await grants(shared)).toEqual(before)
    expect(await changes()).toBe(0)
    expect(await look('CTX-S21')).toEqual(out)
    expect(await look('CTX-S22')).toEqual(back)
    expect(await look('CTX-S23')).toEqual({ subject: 'user-2004', collection: false, held: [partner] })
    // Without the membership, or once the grant is removed, nothing serves the same recipient.
    expect(await look('CTX-S20')).toEqual({ subject: recipient, collection: false, held: [] })
    await change(application(ineligible), [reader(partner)], { slug: 'shared' })
    expect(await look('CTX-S22')).toEqual({ ...back, held: [] })
  })
})
