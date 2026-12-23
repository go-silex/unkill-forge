import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuration, type Env, type Runtime } from '../src/config'
import type { ContextFacts } from '../src/core/actor-confirmation'
import { type ContextualProjection, contextFacts } from '../src/core/actor-projection'
import { editNotes, setVisibility } from '../src/core/artefacts'
import { transferToRecipient } from '../src/core/delegated-transfer'
import {
  type ContextualOperation,
  type OperationCaller,
  runContextualOperation,
  runOperation,
} from '../src/core/operation'
import { providerDeadlineMs, searchPageSize } from '../src/core/provider-client'
import { createShareLink } from '../src/core/share-management'
import { db } from './actor-projection-helpers'
import { createToken, localAdministrator, state } from './conformance-fixture'
import { contextualDirectory, type Person } from './contextual-directory'
import { attached, contextualDocument, inheriting } from './contextual-documents'
import { callerFor, human, instance, outcome, scenario, service } from './contextual-operation-harness'
import { audits, environment, mcp, runtime, toolResult } from './delegated-operation-harness'
import { navigation, read, setupStorage, runtime as start } from './http'
import { mockProvider, setupOidc } from './oidc'

// Selecting contract version 3, and what its application may answer. Installations enter through the Worker
// with their environment alone; facts and directories are read at the operation boundary.
setupStorage()
setupOidc()
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const a = 'ctx-unit-a'
const inherited = {
  mode: 'contextual-inherited',
  contractVersion: '3',
  instance: 'forge-inherited-example',
  application: 'https://app.example',
  identitySource: 'team',
}
const receiving = { ...inherited, mode: 'contextual', contractVersion: '2' }
const legacy = { ...inherited, mode: 'delegated', contractVersion: undefined }
const [source] = JSON.parse(String(environment.AUTH_PROVIDERS))

type Query = { path: string; body: Record<string, unknown> & { search?: { cursor?: string } } }
type Reply = (query: Query) => Response | Promise<Response>

const recording = (calls: Query[], reply: Reply) => ({
  async fetch(input: RequestInfo | URL, init?: RequestInit) {
    const query = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
    calls.push(query)
    return reply(query)
  },
})

function installation(reply: Reply, change: Partial<Env> = {}) {
  const calls: Query[] = []
  const env = {
    ...environment,
    AUTHORITY: JSON.stringify(inherited),
    AUTHORITY_CHANNEL: recording(calls, reply),
    ...change,
  }
  // The harness hands the environment of this target to the Worker, which admits it itself.
  const target: Runtime = { ...runtime, env }
  const call = async (bearer: string, name: string, args: object) =>
    toolResult(await mcp(bearer, name, args, undefined, target))
  return { calls, send: start(env), target, call }
}

const person = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: [],
}
const powers = { create: true, target_internal: true, open_identified: true, open_anonymous: true }

describe('a configuration that asks for contract version 3', () => {
  const setting = (change: object) => ({ AUTHORITY: JSON.stringify({ ...inherited, ...change }) })
  const rest = JSON.stringify(inherited).slice(1)
  const second = {
    AUTH_PROVIDERS: JSON.stringify([source, { ...source, id: 'other' }]),
    AUTH_OTHER_CLIENT_SECRET: environment.AUTH_TEAM_CLIENT_SECRET,
  }

  it.each<[string, Partial<Env>]>([
    ['pairs the mode of version 2 with version 3', setting({ mode: 'contextual' })],
    ['pairs its mode with version 2', setting({ contractVersion: '2' })],
    ['pairs its mode with version 1', setting({ contractVersion: '1' })],
    ['pairs the mode of version 1 with version 3', setting({ mode: 'delegated' })],
    ['names no version', setting({ contractVersion: undefined })],
    ['names no mode', setting({ mode: undefined })],
    ['names two versions', { AUTHORITY: `{"contractVersion":"2",${rest}` }],
    ['names two modes', { AUTHORITY: `{"mode":"contextual",${rest}` }],
    ['has no channel', { AUTHORITY_CHANNEL: undefined }],
    ['restricts sharing with one switch', { EXTERNAL_SHARING: '{"restricted":true}' }],
    ['switches that restriction off', { EXTERNAL_SHARING: '{"restricted":false}' }],
    ['has a second sign-in provider', second as Partial<Env>],
  ])('serves nothing, on any surface, when it %s', async (_, change) => {
    const forge = installation(() => {
      throw new Error('The application must not be asked')
    }, change)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const before = await state()
    const requests: [string | URL, RequestInit][] = [
      ['/artefacts', { headers: navigation }],
      ['/login', { headers: navigation }],
      ['/mcp', { method: 'POST', headers: { authorization: 'Bearer synthetic' } }],
      [new URL('/a/guide/', read), { headers: navigation }],
    ]
    for (const [path, init] of requests) expect((await forge.send(path, init)).status).toBe(503)
    expect(log.mock.calls).toEqual([['Invalid Forge configuration', [expect.any(String)]]])
    expect(forge.calls).toEqual([])
    expect(await state()).toEqual(before)
  })

  it('is admitted with both selectors and names the version it speaks', () => {
    const admitted = configuration({ ...environment, AUTHORITY: JSON.stringify(inherited) })
    expect(admitted).toMatchObject({ contractVersion: '3', authority: { mode: 'delegated' } })
  })
})

describe('an application and an installation of versions 1, 2 and 3', () => {
  const factsOf: Record<string, object> = {
    '1': { ...person, external_sharing: true },
    '2': { ...person, contexts: [attached(a, { ...powers, receive_internal: true })] },
    '3': { ...person, contexts: [inheriting(a, { ...powers, inherited_rank: 'manager' })] },
  }
  // An application answers a query of a version it does not serve with a missing path, or in its own version.
  const serving =
    (served: string[], otherwise: 'missing' | 'its own version'): Reply =>
    ({ path, body }) => {
      const asked = path.split('/')[2].slice(1)
      if (!served.includes(asked) && otherwise === 'missing') return new Response(null, { status: 404 })
      const version = served.includes(asked) ? asked : served[0]
      return Response.json({ ...body, contract_version: version, facts: factsOf[version] })
    }

  it.each(
    [
      { version: '1', setting: legacy },
      { version: '2', setting: receiving },
      { version: '3', setting: inherited },
    ].flatMap(({ version, setting }) =>
      [
        ...['1', '2', '3'].flatMap((served) => [
          { served: [served], otherwise: 'missing' as const },
          { served: [served], otherwise: 'its own version' as const },
        ]),
        { served: ['1', '2', '3'], otherwise: 'missing' as const },
      ].map((app) => ({ version, setting, ...app })),
    ),
  )('version $version, served $served, otherwise $otherwise', async (row) => {
    const { version, setting, served, otherwise } = row
    const forge = installation(serving(served, otherwise), { AUTHORITY: JSON.stringify(setting) })
    const browser = await mockProvider().signedIn(forge.send, 'user-ada')
    // Rights that a fallback to local rules would find.
    await localAdministrator()
    const before = await state()
    const asked = forge.calls.length
    const page = await browser.request('/artefacts', { headers: navigation })
    expect(page.status).toBe(served.includes(version) ? 200 : 503)
    expect(await state()).toEqual(before)
    // One attempt, on its own path and in its own version.
    expect(forge.calls.slice(asked).map(({ path, body }) => [path, body.contract_version])).toEqual([
      [`/forge-authority/v${version}/actor`, version],
    ])
  })

  it('writes nothing when only the answer about groups comes in version 2', async () => {
    const people: Record<string, Person> = {
      'user-ada': { label: 'Ada', contexts: [inheriting(a, { ...powers, inherited_rank: 'editor' })] },
    }
    const channel = contextualDirectory({ version: '3', people }).target.config.authorityChannel
    if (!channel) throw new Error('Expected a channel')
    const forge = installation(async ({ path, body }) => {
      if (!path.endsWith('/groups'))
        return channel.fetch(`https://app.example${path}`, { body: JSON.stringify(body) })
      const groups = (body.describe as string[]).map((ref) => ({
        ref,
        discoverable: true,
        active: true,
        eligible: true,
        label: `Label ${ref}`,
        kind: 'team',
        affiliation: 'external',
      }))
      return Response.json({ ...body, contract_version: '2', groups })
    })
    const bearer = await createToken(await mockProvider().signedIn(forge.send, 'user-ada'), forge.target)
    const publish = { slug: 'guide', files: [{ path: 'index.html', content: 'first' }] }
    expect((await forge.call(bearer, 'publish', publish)).isError).toBe(false)
    const before = await state()
    const asked = forge.calls.length
    const share = { slug: 'guide', groups: [{ reference: 'grp-partners', access: 'reader' }] }
    expect(await forge.call(bearer, 'set_audience', share)).toMatchObject({
      isError: true,
      value: { error: 'unavailable', retryable: true },
    })
    expect(await state()).toEqual(before)
    expect(forge.calls.slice(asked).map(({ path }) => path)).toEqual(
      ['actor', 'groups'].map((name) => `/forge-authority/v3/${name}`),
    )
    expect((await audits()).at(-1)?.detail).toMatchObject({
      contract_version: '3',
      context: a,
      directory: 'groups.describe',
      outcome: 'unavailable',
    })
  })
})

// The operation boundary under version 3, over whatever an application answers, down to its raw text.
function answering(reply: Reply) {
  const sent: Query[] = []
  const { authority } = runtime.config
  if (authority.mode !== 'delegated') throw new Error('Expected a delegated runtime')
  const target: Runtime = {
    ...runtime,
    config: {
      ...runtime.config,
      contractVersion: '3',
      authority: { ...authority, instance },
      authorityChannel: recording(sent, reply),
    },
  }
  return { target, sent }
}
const stating =
  (facts: object): Reply =>
  ({ body }) =>
    Response.json({ ...body, facts })
const holding = (contexts: unknown[], change: object = {}) => ({ ...person, contexts, ...change })
const quiet = inheriting(a)

async function operate<T>(
  reply: Reply,
  run: (operation: ContextualOperation, target: Runtime) => Promise<T>,
  caller: OperationCaller = human('user-2001'),
  context: string | null = null,
) {
  const { target, sent } = answering(reply)
  const result = runContextualOperation(target, 'artefact.read', context, caller, (operation) =>
    run(operation, target),
  )
  return { result, sent }
}
// What the operation did with the facts, and how it was recorded.
async function decided(reply: Reply, caller?: OperationCaller) {
  await db.prepare('DELETE FROM audit_log').run()
  let seen: ContextualProjection | undefined
  const { result, sent } = await operate(
    reply,
    async ({ actor }) => {
      seen = actor
    },
    caller,
  )
  const verdict = await outcome(result)
  const [entry] = await audits()
  return { verdict, seen, sent, detail: entry.detail }
}
const unavailable = { contract_version: '3', confirmation: 'unavailable', outcome: 'unavailable' }
const written = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM members ORDER BY rowid'),
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
    ])
  ).map(({ results }) => results)

describe('the facts of contract version 3', () => {
  const without = (key: string) => Object.fromEntries(Object.entries(quiet).filter(([name]) => name !== key))
  const many = (count: number) => Array.from({ length: count }, (_, at) => inheriting(`ctx-${at}`))

  async function refuses(name: string, facts: object) {
    const before = await written()
    const { verdict, seen, sent, detail } = await decided(stating(facts))
    expect(verdict, name).toBe('unavailable')
    expect(seen, name).toBeUndefined()
    expect(sent, name).toHaveLength(1)
    expect(detail, name).toMatchObject(unavailable)
    expect(await written(), name).toEqual(before)
  }

  it('reads an unusable rank as unavailable, never as none or detachment', async () => {
    const rank = (inherited_rank: unknown) => holding([{ ...quiet, inherited_rank }])
    const invalid: [string, object][] = [
      ['a missing rank', holding([without('inherited_rank')])],
      ['a null rank', rank(null)],
      ['an unknown rank', rank('owner')],
      ['a capitalised rank', rank('Reader')],
      ['a boolean rank', rank(true)],
      ['both encodings', holding([{ ...quiet, receive_internal: false }])],
      ['the version 2 encoding alone', holding([attached(a, { receive_internal: true })])],
    ]
    for (const [name, facts] of invalid) await refuses(name, facts)
  })

  it('reads an invalid or incomplete set of contexts as unavailable', async () => {
    const invalid: [string, object][] = [
      ['101 contexts', holding(many(101))],
      ['one context twice', holding([quiet, quiet])],
      ['one context with two ranks', holding([quiet, inheriting(a, { inherited_rank: 'manager' })])],
      ['no context list', { ...person }],
      ...Object.keys(quiet).map((key): [string, object] => [
        `a context without ${key}`,
        holding([without(key)]),
      ]),
    ]
    for (const [name, facts] of invalid) await refuses(name, facts)
  })

  it('accepts 100 contexts, each with its own rank', async () => {
    const { verdict, seen } = await decided(stating(holding(many(100))))
    expect(verdict).toBe('confirmed')
    expect(seen?.delegated.contexts).toHaveLength(100)
  })

  // The text itself, since an object cannot hold a repeated key. `JSON.parse` would keep the last value.
  const repeating =
    (given: string): Reply =>
    ({ body }) => {
      const text = JSON.stringify({ ...body, facts: holding([quiet]) })
      return new Response(text.replace('"inherited_rank":"none"', given))
    }

  it('confirms the same text with the rank given once', async () => {
    const { verdict, seen } = await decided(repeating('"inherited_rank":"manager"'))
    expect(verdict).toBe('confirmed')
    expect(seen && contextFacts(seen, a)).toMatchObject({ inherited_rank: 'manager' })
  })

  it.each([
    ['the higher rank first', '"inherited_rank":"manager","inherited_rank":"none"'],
    ['the higher rank last', '"inherited_rank":"none","inherited_rank":"manager"'],
    ['the same rank twice', '"inherited_rank":"none","inherited_rank":"none"'],
    ['an escaped spelling of the key', '"inherited_rank":"none","inherited\\u005frank":"manager"'],
  ])('refuses an answer that gives the rank twice: %s', async (_, given) => {
    const { verdict, seen, detail } = await decided(repeating(given))
    expect(verdict).toBe('unavailable')
    expect(seen).toBeUndefined()
    expect(detail).toMatchObject(unavailable)
  })

  it('is unavailable when the application does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { verdict, sent, detail } = await decided(async () => {
      await vi.advanceTimersByTimeAsync(providerDeadlineMs + 1)
      return new Promise<never>(() => {})
    })
    expect(verdict).toBe('unavailable')
    expect(sent).toHaveLength(1)
    expect(detail).toMatchObject(unavailable)
  })

  it('refuses an answer in version 2 to the version 3 path', async () => {
    const { verdict, seen, sent, detail } = await decided(({ body }) =>
      Response.json({ ...body, contract_version: '2', facts: holding([quiet]) }),
    )
    expect(verdict).toBe('unavailable')
    expect(seen).toBeUndefined()
    expect(sent.map(({ path }) => path)).toEqual(['/forge-authority/v3/actor'])
    expect(detail).toMatchObject(unavailable)
  })

  const denied = { contract_version: '3', confirmation: 'confirmed', outcome: 'denied' }
  const ranks = ['reader', 'editor', 'manager'] as const
  const beyond = ['create', 'target_internal', 'open_identified', 'open_anonymous'] as const
  const administrations = [
    { global: true, scopes: [] },
    { global: false, scopes: ['grp-team-a1'] },
  ]

  it('gives an external person, and their agent, no rank at all', async () => {
    const agent = callerFor(scenario('CTX-A02').wire[0].request.actor)
    const external = (contexts: ContextFacts[], change: object = {}) =>
      stating(holding(contexts, { affiliation: 'external', ...change }))
    for (const caller of [human('user-2001'), agent]) {
      expect((await decided(external([quiet]), caller)).verdict).toBe('confirmed')
      for (const inherited_rank of ranks) {
        const facts = external([inheriting(a, { inherited_rank })])
        const { verdict, seen, detail } = await decided(facts, caller)
        expect(verdict, inherited_rank).toBe('refused: forbidden')
        expect(seen, inherited_rank).toBeUndefined()
        expect(detail, inherited_rank).toMatchObject(denied)
      }
    }
  })

  it('refuses a service any power or administration, whatever its rank', async () => {
    const held = inheriting(a, { inherited_rank: 'manager' })
    for (const power of beyond) {
      const facts = stating(holding([{ ...held, [power]: true }]))
      const { verdict, detail } = await decided(facts, service)
      expect(verdict, power).toBe('refused: forbidden')
      expect(detail, power).toMatchObject(denied)
    }
    for (const administration of administrations) {
      const { verdict, detail } = await decided(stating(holding([held], { administration })), service)
      expect(verdict).toBe('refused: forbidden')
      expect(detail).toMatchObject(denied)
    }
  })

  it('lets a service edit at the rank it inherits, and open no new route', async () => {
    await contextualDocument({ slug: 'guide', context: a, owner: 'someone' })
    const by = (inherited_rank: 'none' | (typeof ranks)[number]) =>
      stating(holding([inheriting(a, { inherited_rank })]))
    const editing = async (inherited_rank: 'none' | (typeof ranks)[number], expectedRevision: number) => {
      const { result } = await operate(
        by(inherited_rank),
        ({ actor }, target) => editNotes(target, actor, { slug: 'guide', notes: null, expectedRevision }),
        service,
        a,
      )
      return outcome(result)
    }
    expect(await editing('none', 1)).toBe('refused: not_found')
    expect(await editing('reader', 1)).toBe('refused: forbidden')
    expect(await editing('editor', 1)).toBe('confirmed')
    const before = await written()
    const routes: ((actor: ContextualProjection, target: Runtime) => Promise<unknown>)[] = [
      (actor, target) => setVisibility(target, actor, 'guide', 'public'),
      (actor, target) => createShareLink(target, actor, { slug: 'guide' }),
    ]
    for (const open of routes) {
      await db.prepare('DELETE FROM audit_log').run()
      const { result } = await operate(by('manager'), ({ actor }, target) => open(actor, target), service, a)
      await expect(result).rejects.toMatchObject({ reason: 'ceiling_route' })
      expect((await audits())[0].detail).toMatchObject(denied)
    }
    expect(await written()).toEqual(before)
    expect(await db.prepare('SELECT count(*) AS n FROM share_links').first('n')).toBe(0)
  })

  it('records the version, context and directory kind, never a rank, a context or a group', async () => {
    const facts = holding(
      [inheriting(a, { inherited_rank: 'editor' }), inheriting('ctx-unit-z', { inherited_rank: 'reader' })],
      { groups: ['grp-hidden'] },
    )
    const { result } = await operate(
      (query) => (query.path.endsWith('/actor') ? stating(facts)(query) : groupPage(query)),
      ({ groups }) => groups.search('synthetic'),
      human('user-2001'),
      a,
    )
    await result
    const [{ detail, detail_json }] = await audits()
    expect(detail).toMatchObject({
      contract_version: '3',
      context: a,
      directory: 'groups.search',
      outcome: 'allowed',
    })
    expect(detail_json).not.toMatch(
      /inherited|reader|editor|manager|affiliation|"contexts"|"groups":|grp-|ctx-unit-z/,
    )
  })
})

const group = {
  ref: 'grp-found',
  discoverable: true,
  active: true,
  eligible: true,
  label: 'Synthetic group',
  kind: 'team',
  affiliation: 'internal',
}
const found = {
  kind: 'human',
  subject: 'user-ben',
  discoverable: true,
  known: true,
  eligible_owner: true,
  label: 'Ben',
}
// One page of a directory, which has a second one. `version` is the one it claims to speak.
const page = (query: Query, entries: object, version = '3') => {
  const { search, ...echo } = query.body
  const next_cursor = search?.cursor === undefined ? 'page-2' : null
  return Response.json({ ...echo, contract_version: version, ...entries, next_cursor })
}
const groupPage = (query: Query, version?: string) => page(query, { groups: [group] }, version)
const peoplePage = (query: Query, version?: string) =>
  page(query, { subjects: [{ ...found, context: query.body.context }] }, version)

describe('the directories under contract version 3', () => {
  const owner = stating(holding([quiet]))
  const directories = {
    groups: {
      reply: groupPage,
      search: ({ groups }: ContextualOperation, cursor?: string) => groups.search('synth', cursor),
      listed: { groups: [group] },
    },
    subjects: {
      reply: peoplePage,
      search: ({ subjects }: ContextualOperation, cursor?: string) => subjects.search(a, 'synth', cursor),
      listed: { recipients: [{ subject: 'user-ben', label: 'Ben' }] },
    },
  }

  async function exchange(name: keyof typeof directories, cursor?: string, version?: string) {
    const { reply } = directories[name]
    const search: (operation: ContextualOperation, cursor?: string) => Promise<unknown> =
      directories[name].search
    const { result, sent } = await operate(
      (query) => (query.path.endsWith('/actor') ? owner(query) : reply(query, version)),
      (operation) => search(operation, cursor),
      human('user-2001'),
      a,
    )
    return { answer: await result, sent }
  }

  it.each(Object.keys(directories) as (keyof typeof directories)[])(
    'pages %s on the version 3 path, with the cursor in the search',
    async (name) => {
      const first = await exchange(name)
      expect(first.sent.map(({ path }) => path)).toEqual([
        '/forge-authority/v3/actor',
        `/forge-authority/v3/${name}`,
      ])
      expect(first.sent[1].body).toMatchObject({ contract_version: '3', instance, context: a })
      expect(first.sent[1].body.search).toEqual({ text: 'synth', limit: searchPageSize })
      expect(first.answer).toMatchObject({ outcome: 'found', next: 'page-2', ...directories[name].listed })
      const second = await exchange(name, 'page-2')
      expect(second.sent[1].body.search).toEqual({ text: 'synth', limit: searchPageSize, cursor: 'page-2' })
      expect(second.sent[1].body).not.toHaveProperty('cursor')
      expect(second.answer).toMatchObject({ outcome: 'found', next: null })
    },
  )

  it.each(Object.keys(directories) as (keyof typeof directories)[])(
    'takes an answer about %s in version 2 as unavailable',
    async (name) => {
      const { answer, sent } = await exchange(name, undefined, '2')
      expect(answer).toEqual({ outcome: 'unavailable' })
      expect(sent).toHaveLength(2)
    },
  )

  it.each(['2', '3'])('transfers on a version %s answer about people only when it is 3', async (version) => {
    const id = await contextualDocument({ slug: 'guide', context: a, owner: 'owner' })
    const people = { owner: { label: 'Owner', contexts: [a] }, next: { label: 'Next', contexts: [a] } }
    const { target } = contextualDirectory({
      version: '3',
      people,
      distort: ({ body }) => ({ body: { ...body, contract_version: version } }),
    })
    const expectedOwnerId = await db.prepare('SELECT owner_id FROM artefacts').first<string>('owner_id')
    if (!expectedOwnerId) throw new Error('Expected an owner')
    const before = await written()
    const change = { newOwner: { subject: 'next' }, expectedOwnerId, artefactId: id }
    const attempt = await outcome(
      runOperation(
        target,
        'artefact.transfer',
        human('owner'),
        (context) => transferToRecipient(target, context, 'guide', change),
        { slug: 'guide' },
      ),
    )
    const entry = (await audits()).at(-1)?.detail
    if (version === '3') {
      expect(attempt).toBe('confirmed')
      expect(entry).toMatchObject({ outcome: 'allowed' })
      expect(await db.prepare('SELECT owner_id FROM artefacts').first('owner_id')).not.toBe(expectedOwnerId)
    } else {
      expect(attempt).toBe('unavailable')
      expect(entry).toMatchObject({ contract_version: '3', context: a, outcome: 'unavailable' })
      expect(entry.directory).toMatch(/^subjects\./)
      // The member row of the recipient would be the first trace of a transfer.
      expect(await written()).toEqual(before)
    }
  })
})
