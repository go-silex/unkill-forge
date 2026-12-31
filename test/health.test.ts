import { env } from 'cloudflare:test'
import { afterEach, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { manage, navigation, provider, read, runtime, setupStorage } from './http'

setupStorage()
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const short = 'https://short.forge.example'
const body = '{"service":"unkill-forge","status":"ok"}'

const accessed = vi.fn()
/** A binding whose every method fails and records the call. Configuration only checks that they exist. */
function broken(name: string) {
  return new Proxy(
    {},
    {
      get: (_target, method) => () => {
        accessed(name, method)
        throw new Error(`${name} is down`)
      },
    },
  ) as never
}

const instances: [string, Partial<Env>, Record<string, string>][] = [
  ['the default instance', {}, {}],
  [
    'a browser navigation with cookies',
    {},
    { ...navigation, cookie: '__Host-forge=stale; __Host-forge-language=fr' },
  ],
  [
    'another brand, theme and locale',
    {
      FORGE_NAME: 'Ember',
      LOCALE: 'fr',
      BRAND: '{"accent":"#123a6f","landingText":"Ember landing","label":"Ember & Co"}',
      THEME: broken('THEME'),
      PUBLIC_INDEX: 'true',
    },
    { 'Accept-Language': 'en' },
  ],
  [
    'delegated authority',
    {
      ADMIN_EMAILS: '',
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]),
      AUTHORITY: JSON.stringify({
        mode: 'contextual-inherited',
        contractVersion: '3',
        instance: 'forge-example',
        application: 'https://app.example',
        identitySource: provider.id,
      }),
      AUTHORITY_CHANNEL: broken('AUTHORITY_CHANNEL'),
    },
    {},
  ],
]

it.each(instances)(
  'identifies the engine without storage or network: %s',
  async (_name, overrides, headers) => {
    accessed.mockClear()
    const outbound = vi.fn(() => Promise.reject(new Error('No outgoing request')))
    vi.stubGlobal('fetch', outbound)
    const send = runtime({
      ...overrides,
      DB: broken('DB'),
      BLOBS: broken('BLOBS'),
      OAUTH_KV: broken('OAUTH_KV'),
    })

    const response = await send(`${read}/health`, { headers, redirect: 'manual' })
    expect(response.status).toBe(200)
    // The full header set: no cookie, location, version or instance data.
    const expected = {
      'cache-control': 'no-store',
      // Explicit, or the runtime sends it for GET and omits it for HEAD.
      'content-length': '40',
      'content-type': 'application/json',
      'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
    }
    expect(Object.fromEntries(response.headers)).toEqual(expected)
    expect(await response.text()).toBe(body)

    const head = await send(`${read}/health`, { method: 'HEAD', headers, redirect: 'manual' })
    expect(head.status).toBe(200)
    expect(Object.fromEntries(head.headers)).toEqual(expected)
    expect(head.body).toBeNull()

    expect(accessed).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
  },
)

it('answers other methods and nearby paths on the read origin as any unknown path', async () => {
  const send = runtime()
  for (const [path, method] of [
    ['/health', 'POST'],
    ['/health', 'OPTIONS'],
    ['/health/', 'GET'],
    ['/healthz', 'GET'],
    ['/Health', 'GET'],
    ['/health/live', 'GET'],
  ]) {
    const response = await send(`${read}${path}`, { method })
    const unknown = await send(`${read}/no-such-page`, { method })
    expect(response.status, `${method} ${path}`).toBe(404)
    expect(Object.fromEntries(response.headers)).toEqual(Object.fromEntries(unknown.headers))
    expect(await response.text()).toBe(await unknown.text())
  }
})

it('has no health route on the manage origin, an unknown origin or a mismatched Host', async () => {
  const send = runtime()
  const onManage = await send(`${manage}/health`, { redirect: 'manual' })
  const unknown = await send(`${manage}/no-such-page`, { redirect: 'manual' })
  expect(onManage.status).toBe(unknown.status)
  expect(await onManage.text()).not.toContain('unkill-forge')

  for (const response of [
    await send('https://elsewhere.example/health'),
    await send(`${read}/health`, { headers: { Host: 'elsewhere.example' } }),
  ]) {
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not found')
  }
})

it('leaves the short origin to its codes, including one named health', async () => {
  const send = runtime({ SHORT_ORIGIN: short })
  expect((await send(`${short}/health`, { redirect: 'manual' })).status).toBe(404)

  await db.batch([
    db.prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES ('publisher', 'human', 'Publisher', 'publisher', 'active', 0)`),
    db.prepare(`INSERT INTO short_links (id, code, target_url, created_by, created_at, updated_by, updated_at)
      VALUES ('link', 'health', 'https://example.com/target', 'publisher', 0, 'publisher', 0)`),
  ])
  const response = await send(`${short}/health`, { redirect: 'manual' })
  expect(response.status).toBe(302)
  expect(response.headers.get('Location')).toBe('https://example.com/target')
})

it('keeps the 503 of an invalid configuration', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const response = await runtime({ MANAGE_ORIGIN: read })(`${read}/health`)
  expect(response.status).toBe(503)
  expect(await response.text()).toBe('Forge is unavailable')
})
