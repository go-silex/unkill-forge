import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env, Runtime } from '../src/config'
import { db } from './actor-projection-helpers'
import { createToken, localAdministrator, state } from './conformance-fixture'
import { contextualDirectory, type Person } from './contextual-directory'
import { attached } from './contextual-documents'
import { audits, environment, mcp, runtime, toolResult } from './delegated-operation-harness'
import { navigation, read, setupStorage, runtime as start } from './http'
import { mockProvider, setupOidc } from './oidc'

// Startup under contract version 2 on a new, empty installation with an instance of its own. Nothing is
// seeded, and every request enters through the Worker with its environment alone.
setupStorage()
setupOidc()
afterEach(() => vi.restoreAllMocks())

const a = 'ctx-unit-a'
const instance = 'forge-contextual-example'
const authority = {
  mode: 'contextual',
  contractVersion: '2',
  instance,
  application: 'https://app.example',
  identitySource: 'team',
}
const legacy = { ...authority, mode: 'delegated', contractVersion: undefined }
const [source] = JSON.parse(String(environment.AUTH_PROVIDERS))

type Query = { path: string; body: Record<string, unknown> }
type Reply = (query: Query) => Response | Promise<Response>
function installation(reply: Reply, change: Partial<Env> = {}) {
  const calls: Query[] = []
  const channel = {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const query = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
      calls.push(query)
      return reply(query)
    },
  }
  const env = {
    ...environment,
    AUTHORITY: JSON.stringify(authority),
    AUTHORITY_CHANNEL: channel,
    ...change,
  }
  // The harness hands the environment of this target to the Worker, which admits it itself.
  const target: Runtime = { ...runtime, env }
  const call = async (bearer: string, name: string, args: object) =>
    toolResult(await mcp(bearer, name, args, undefined, target))
  return { calls, send: start(env), target, call }
}

const files = [{ path: 'index.html', content: 'first' }]
const groups = [{ reference: 'grp-partners', access: 'reader' }]
const creator = { create: true, receive_internal: true, target_internal: true }

// An application of version 2: its people, and external groups anybody may discover.
function application(people: Record<string, Person>): Reply {
  const channel = contextualDirectory({ people }).target.config.authorityChannel
  if (!channel) throw new Error('Expected a channel')
  return async ({ path, body }) => {
    if (!path.endsWith('/groups'))
      return channel.fetch(`https://app.example${path}`, { body: JSON.stringify(body) })
    const described = (body.describe as string[]).map((ref) => ({
      ref,
      discoverable: true,
      active: true,
      eligible: true,
      label: `Label ${ref}`,
      kind: 'team',
      affiliation: 'external',
    }))
    return Response.json({ ...body, groups: described })
  }
}

it('starts empty, lets a person create, and decides each opening on its own power', async () => {
  const people: Record<string, Person> = {
    'user-ada': { label: 'Ada', contexts: [attached(a, creator)] },
    'user-ben': { label: 'Ben', contexts: [a] },
    'user-root': { label: 'Root', admin: true },
  }
  const forge = installation(application(people))
  expect(await state()).toMatchObject({
    objects: [],
    members: [],
    identities: [],
    artefacts: [],
    artefact_grants: [],
    share_links: [],
    short_links: [],
  })

  const signIn = (subject: string) => mockProvider().signedIn(forge.send, subject)
  const bearer = await createToken(await signIn('user-ada'), forge.target)
  const call = (name: string, args: object = {}) => forge.call(bearer, name, { slug: 'guide', ...args })
  expect(await call('publish', { files })).toMatchObject({
    isError: false,
    value: { revision: 1, context: a },
  })
  expect(await db.prepare('SELECT context_instance, context_ref FROM artefacts').first()).toEqual({
    context_instance: instance,
    context_ref: a,
  })

  // Without a presentation the write only shows the audience to confirm.
  const share = async () => {
    const { value } = await call('set_audience', { groups })
    expect(value.reason).toBe('audience_changed')
    return call('set_audience', { groups, presentation: value.audience.presentation })
  }
  const publicly = () => call('set_visibility', { visibility: 'public' })
  const powerMissing = { isError: true, value: { error: 'forbidden', reason: 'power_missing' } }

  const closed = await state()
  expect(await publicly()).toMatchObject(powerMissing)
  expect(await call('create_share_link')).toMatchObject(powerMissing)
  expect(await share()).toMatchObject(powerMissing)
  people['user-ada'].contexts = [attached(a, { ...creator, open_anonymous: true })]
  expect(await share()).toMatchObject(powerMissing)
  expect(await state()).toEqual(closed)

  people['user-ada'].contexts = [attached(a, { ...creator, open_identified: true })]
  expect((await share()).isError).toBe(false)
  const shared = await state()
  expect(await publicly()).toMatchObject(powerMissing)
  expect(await state()).toEqual(shared)
  people['user-ada'].contexts = [attached(a, { ...creator, open_anonymous: true })]
  expect((await publicly()).isError).toBe(false)

  // The owner leaves the context: an administrator finds the document and gives it to someone attached.
  await signIn('user-ben')
  people['user-ada'].contexts = []
  expect((await call('publish', { files, mode: 'replace', expectedRevision: 1 })).isError).toBe(true)
  const root = await signIn('user-root')
  const listing = await root.request('/admin/owners', { headers: navigation })
  expect(listing.status).toBe(200)
  expect(await listing.text()).toContain('/artefacts/guide/owner')
  const document = await db
    .prepare('SELECT id, owner_id FROM artefacts')
    .first<{ id: string; owner_id: string }>()
  if (!document) throw new Error('Expected the document')
  const transferred = await root.post('/artefacts/guide/owner', {
    action: 'transfer',
    recipient: JSON.stringify('user-ben'),
    artefactId: document.id,
    expectedOwnerId: document.owner_id,
  })
  expect(transferred.status).toBe(303)
  const owner = await db
    .prepare('SELECT m.delegated_subject AS subject FROM artefacts a JOIN members m ON m.id = a.owner_id')
    .first('subject')
  expect(owner).toBe('user-ben')

  expect(new Set(forge.calls.map(({ path }) => path))).toEqual(
    new Set(['actor', 'groups', 'subjects'].map((name) => `/forge-authority/v2/${name}`)),
  )
  for (const { body } of forge.calls) expect(body).toMatchObject({ contract_version: '2', instance })
  for (const { detail } of await audits()) expect(detail).toMatchObject({ contract_version: '2' })
})

describe('an application and an installation of different versions', () => {
  const facts = {
    status: 'active',
    affiliation: 'internal',
    administration: { global: false, scopes: [] },
    groups: [],
  }
  const powers = { ...creator, open_identified: true, open_anonymous: true }
  const factsOf: Record<string, object> = {
    '1': { ...facts, external_sharing: true },
    '2': { ...facts, contexts: [attached(a, powers)] },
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
      { version: '2', setting: authority },
    ].flatMap(({ version, setting }) =>
      [
        { served: ['1'], otherwise: 'missing' as const },
        { served: ['1'], otherwise: 'its own version' as const },
        { served: ['2'], otherwise: 'missing' as const },
        { served: ['2'], otherwise: 'its own version' as const },
        { served: ['1', '2'], otherwise: 'missing' as const },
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
    expect(forge.calls.slice(asked).map(({ path, body }) => [path, body.contract_version])).toEqual([
      [`/forge-authority/v${version}/actor`, version],
    ])
  })

  it('writes nothing when only the answer about groups comes in version 1', async () => {
    const answer = application({ 'user-ada': { label: 'Ada', contexts: [attached(a, powers)] } })
    const forge = installation(async (query) => {
      const response = await answer(query)
      if (!query.path.endsWith('/groups')) return response
      return Response.json({ ...(await response.json<object>()), contract_version: '1' })
    })
    const bearer = await createToken(await mockProvider().signedIn(forge.send, 'user-ada'), forge.target)
    expect((await forge.call(bearer, 'publish', { slug: 'guide', files })).isError).toBe(false)
    const before = await state()
    expect(await forge.call(bearer, 'set_audience', { slug: 'guide', groups })).toMatchObject({
      isError: true,
      value: { error: 'unavailable', retryable: true },
    })
    expect(await state()).toEqual(before)
  })
})

describe('a configuration that asks for contract version 2', () => {
  const setting = (change: object) => ({ AUTHORITY: JSON.stringify({ ...authority, ...change }) })
  const provider = (change: object) => ({ AUTH_PROVIDERS: JSON.stringify([{ ...source, ...change }]) })
  const rest = JSON.stringify(authority).slice(1)

  it.each<[string, Partial<Env>]>([
    ['names no version', setting({ contractVersion: undefined })],
    ['names version 1', setting({ contractVersion: '1' })],
    ['names two versions', { AUTHORITY: `{"contractVersion":"1",${rest}` }],
    ['uses the mode of version 1', setting({ mode: 'delegated' })],
    ['uses the standalone mode', setting({ mode: 'standalone' })],
    ['names two modes', { AUTHORITY: `{"mode":"delegated",${rest}` }],
    ['names no instance', setting({ instance: undefined })],
    ['names no application', setting({ application: undefined })],
    ['names another identity source', setting({ identitySource: 'other' })],
    ['has no channel', { AUTHORITY_CHANNEL: undefined }],
    ['restricts sharing with one switch', { EXTERNAL_SHARING: '{"restricted":true}' }],
    ['switches that restriction off', { EXTERNAL_SHARING: '{"restricted":false}' }],
    ['designates a sharing group', { EXTERNAL_SHARING: '{"restricted":true,"group":"sharing"}' }],
    ['names a local administrator', { ADMIN_EMAILS: 'ada@example.test' }],
    ['allows manual groups', { ALLOW_MANUAL_GROUPS: 'true' }],
    ['admits people locally', provider({ autoJoin: true })],
    ['takes access requests', provider({ accessRequests: true })],
    ['decides locally who is internal', provider({ internal: { domains: ['example.test'] } })],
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
})
