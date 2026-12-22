import { createScheduledController } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env, Runtime } from '../src/config'
import worker from '../src/index'
import { db } from './actor-projection-helpers'
import {
  agentClient,
  all,
  type Client,
  connect,
  createToken,
  each,
  expectAgreedAudit,
  identitySource,
  localAdministrator,
  person,
  SyntheticApplication,
  signIn,
  state,
} from './conformance-fixture'
import {
  application,
  audits,
  environment,
  lookups,
  mcp,
  runtime,
  toolResult,
} from './delegated-operation-harness'
import { navigation, read, setupStorage, runtime as start } from './http'
import { setupOidc } from './oidc'

// Startup in delegated mode on a new, empty installation: nothing is seeded, and every request enters
// through the Worker with its environment alone.
setupStorage()
setupOidc()
beforeEach(() => {
  application.calls = []
  application.during = undefined
})
afterEach(() => vi.restoreAllMocks())

const ada = 'user-ada'
const ben = 'user-ben'
const service = 'service-42'
const authority = JSON.parse(String(environment.AUTHORITY))
const [source] = JSON.parse(String(environment.AUTH_PROVIDERS))

async function publishFirst(bearer: string, slug: string) {
  const files = [{ path: 'index.html', content: 'first' }]
  const created = await toolResult(
    await mcp(bearer, 'publish', { slug, mode: 'replace', expectedRevision: 0, files }),
  )
  expect(created).toMatchObject({ isError: false, value: { revision: 1 } })
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
  if (!id) throw new Error('Expected a published document')
  return { id, slug }
}
const bearerOf = async (subject: string) => createToken(await signIn(subject))

it('serves a new installation from its first sign-in, on the facts of the application alone', async () => {
  const app = new SyntheticApplication(
    { [ada]: person(['grp-guild']), [ben]: person(['grp-team']) },
    { [service]: person(['grp-team']) },
  )
  const author = await bearerOf(ada)
  const clients = await connect(ben)
  const guide = await publishFirst(author, 'guide')

  const { value } = await toolResult(await mcp(author, 'get_artefact', { slug: 'guide' }))
  const shared = await mcp(author, 'set_audience', {
    slug: 'guide',
    internalAccess: 'none',
    groups: [{ reference: 'grp-team', access: 'editor' }],
    presentation: value.audience.presentation,
  })
  expect((await toolResult(shared)).isError).toBe(false)
  const sign = await (await identitySource())('k1')
  const job = agentClient('token', await sign(service))
  expect(await each(clients, (client) => client.read(guide))).toEqual(all('done'))
  expect(await each(clients, (client) => client.tag(guide, `by-${client.name}`))).toEqual(all('done'))
  expect([await job.read(guide), await job.tag(guide, 'by-service')]).toEqual(['done', 'done'])
  expect(
    lookups()
      .slice(-1)
      .map(({ body }) => body.actor),
  ).toEqual([{ kind: 'service', subject: service }])

  // No local right was created on the way, and one that appears changes nothing below.
  const { results } = await db
    .prepare("SELECT DISTINCT role, status FROM members WHERE kind = 'human'")
    .all<object>()
  expect(results).toEqual([{ role: 'viewer', status: 'pending' }])
  await localAdministrator()

  app.member(ben, ({ memberships }) => memberships.clear())
  app.change(({ services }) => services.get(service)?.memberships.clear())
  const before = await state()
  for (const operation of [
    (client: Client) => client.tag(guide, 'late'),
    (client: Client) => client.read(guide),
  ]) {
    expect(await each(clients, operation)).toEqual(all('refused'))
    expect(await operation(job)).toBe('refused')
  }

  application.answer = () => 'fail'
  const asked = lookups().length
  for (const client of [...clients, job]) expect(await client.tag(guide, 'outage')).toBe('unavailable')
  expect(lookups()).toHaveLength(asked + 4)
  expect((await audits()).slice(-4).map(({ detail }) => detail.outcome)).toEqual(Array(4).fill('unavailable'))
  expect(await state()).toEqual(before)
  await expectAgreedAudit()
})

it('runs its scheduled maintenance without asking the application', async () => {
  new SyntheticApplication({ [ada]: person() })
  const guide = await publishFirst(await bearerOf(ada), 'guide')
  const asked = application.calls.length
  await worker.scheduled(createScheduledController({ cron: '0 3 * * *' }), environment)
  expect(application.calls).toHaveLength(asked)
  expect(await agentClient('token', await bearerOf(ada)).read(guide)).toBe('done')
})

it('opens external access freely unless the installation restricts it', async () => {
  // Every fact of the synthetic application says that this person lacks the capability.
  new SyntheticApplication({ [ada]: person() })
  const bearer = await bearerOf(ada)
  await publishFirst(bearer, 'guide')
  const restricted: Runtime = {
    ...runtime,
    env: { ...environment, EXTERNAL_SHARING: JSON.stringify({ restricted: true }) },
  }
  const open = async (target: Runtime) =>
    toolResult(
      await mcp(bearer, 'set_visibility', { slug: 'guide', visibility: 'public' }, undefined, target),
    )
  const before = await state()
  expect(await open(restricted)).toMatchObject({
    isError: true,
    value: { error: 'forbidden', reason: 'external_sharing' },
  })
  expect(await state()).toEqual(before)
  expect((await open(runtime)).isError).toBe(false)
})

describe('an installation that was delegated', () => {
  // Each environment starts as a new deployment would.
  const requests = (bearer: string): [string | URL, RequestInit][] => [
    ['/artefacts', { headers: navigation }],
    ['/login', { headers: navigation }],
    ['/mcp', { method: 'POST', headers: { authorization: `Bearer ${bearer}` } }],
    [new URL('/a/guide/', read), { headers: navigation }],
  ]

  it.each<[string, Partial<Env>]>([
    ['loses its channel', { AUTHORITY_CHANNEL: undefined }],
    ['loses its provider secret', { AUTH_TEAM_CLIENT_SECRET: undefined }],
    ['has an empty authority', { AUTHORITY: '' }],
    ['has an incomplete authority', { AUTHORITY: JSON.stringify({ ...authority, instance: undefined }) }],
    ['mixes both modes', { AUTHORITY: JSON.stringify({ ...authority, mode: 'standalone' }) }],
    ['asks for another contract', { AUTHORITY: JSON.stringify({ ...authority, contractVersion: '2' }) }],
    ['names a local administrator', { ADMIN_EMAILS: `${ada}@example.test` }],
    ['admits people locally', { AUTH_PROVIDERS: JSON.stringify([{ ...source, autoJoin: true }]) }],
    [
      'has a second sign-in provider',
      { AUTH_PROVIDERS: JSON.stringify([source, { ...source, id: 'other' }]), AUTH_OTHER_CLIENT_SECRET: 'x' },
    ],
  ])('serves nothing, on any surface, once it %s', async (_name, change) => {
    new SyntheticApplication({ [ada]: person() })
    const bearer = await bearerOf(ada)
    await publishFirst(bearer, 'guide')
    await localAdministrator()
    const before = await state()
    const asked = application.calls.length
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const send = start({ ...environment, ...change })
    for (const [path, init] of requests(bearer)) expect((await send(path, init)).status).toBe(503)
    expect(log.mock.calls).toEqual([['Invalid Forge configuration', [expect.any(String)]]])
    expect(application.calls).toHaveLength(asked)
    expect(await state()).toEqual(before)
  })
})

it('stays standalone without the setting, and never asks the application', async () => {
  const send = start({ AUTHORITY_CHANNEL: environment.AUTHORITY_CHANNEL })
  expect((await send('/login', { headers: navigation })).status).toBe(200)
  expect((await send('/artefacts', { headers: navigation })).status).not.toBe(503)
  expect(application.calls).toEqual([])
})
