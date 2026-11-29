import { expect, it } from 'vitest'
import { admin, Browser, manage, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

const endpoint = '/_forge/scheme'
const cookie = '__Host-forge-scheme'
const cookieFlags = 'Secure; HttpOnly; SameSite=Lax'

setupStorage()
setupOidc()

it.each([manage, read])('sets and clears a scheme on %s without losing the local path', async (origin) => {
  const browser = new Browser(runtime())
  const path = `${origin}${endpoint}`
  const local = '/?q=plan&view=list#results'
  const set = await browser.post(path, { scheme: 'dark', return: local }, origin)
  expect(set.status).toBe(303)
  expect(set.headers.get('Location')).toBe(local)
  expect(set.headers.get('Set-Cookie')).toBe(`${cookie}=dark; Path=/; Max-Age=31536000; ${cookieFlags}`)

  const clear = await browser.request(path, {
    method: 'POST',
    headers: { Origin: origin, Referer: `${origin}/?view=list` },
    body: new URLSearchParams({ scheme: 'system' }),
  })
  expect(clear.status).toBe(303)
  expect(clear.headers.get('Location')).toBe('/?view=list')
  expect(clear.headers.get('Set-Cookie')).toBe(`${cookie}=; Path=/; Max-Age=0; ${cookieFlags}`)
  expect(browser.cookie(cookie)).toBeUndefined()
})

it.each([manage, read])('refuses invalid forms on %s without setting a cookie', async (origin) => {
  const send = runtime()
  const path = `${origin}${endpoint}`
  const get = await send(path)
  expect(get.status).toBe(405)
  expect(get.headers.get('Allow')).toBe('POST')
  const cases = [
    [undefined, { scheme: 'light', return: '/' }, 403],
    [`${origin}.example`, { scheme: 'light', return: '/' }, 403],
    [origin, { scheme: 'auto', return: '/' }, 400],
    [origin, { scheme: 'dark', return: '//example.test' }, 400],
    [origin, { scheme: 'dark', return: '/.%2e/%252fexample.test' }, 400],
  ] as const
  for (const [source, fields, status] of cases) {
    const response = await send(path, {
      method: 'POST',
      headers: source ? { Origin: source } : undefined,
      body: new URLSearchParams(fields),
    })
    expect(response.status).toBe(status)
    expect(response.headers.has('Set-Cookie')).toBe(false)
  }
})

it.each(['system', 'light', 'dark'] as const)(
  'renders %s server-side and marks it in Manage',
  async (scheme) => {
    const send = runtime({ PUBLIC_INDEX: 'true' })
    const browser = await mockProvider().signedIn(send, admin)
    if (scheme !== 'system') {
      expect((await browser.post(endpoint, { scheme, return: '/artefacts' })).status).toBe(303)
    }
    const root = scheme === 'system' ? '<html lang="en">' : `<html lang="en" data-forge-scheme="${scheme}">`
    const value = browser.cookie(cookie)
    const headers = value ? { Cookie: `${cookie}=${value}` } : undefined
    const shell = await browser.request('/artefacts')
    expect(shell.status).toBe(200)
    expect(shell.headers.get('Cache-Control')).toContain('no-store')
    const catalogue = await shell.text()
    expect(catalogue).toContain(root)
    expect(catalogue).toContain('<legend>Theme</legend>')
    for (const [choice, label] of [
      ['system', 'System'],
      ['light', 'Light'],
      ['dark', 'Dark'],
    ]) {
      const button = `name="scheme" value="${choice}" aria-label="${label}" title="${label}"`
      expect(catalogue.split(`${button} aria-pressed="${choice === scheme}"`)).toHaveLength(3)
    }
    for (const path of ['/login', `${read}/`]) {
      const session = await send(path, { headers })
      expect(session.status).toBe(200)
      expect(session.headers.get('Cache-Control')).toContain('no-store')
      const page = await session.text()
      expect(page).toContain(root)
      expect(page).not.toContain(`action="${endpoint}"`)
    }
    expect(await (await send('/login')).text()).toContain('<html lang="en">')
  },
)

it.each([false, true])('honours a scheme in a bound theme only when opted in (%s)', async (enabled) => {
  const send = runtime({
    THEME: { fetch: () => new Response(null, { status: 404 }) },
    ...(enabled ? { BRAND: '{"schemeChoice":true}' } : {}),
  })
  const browser = await mockProvider().signedIn(send, admin)
  const response = await send('/artefacts', {
    headers: { 'Accept-Language': 'fr', Cookie: `${browser.cookieHeader()}; ${cookie}=dark` },
  })
  expect(response.status).toBe(200)
  const page = await response.text()
  if (enabled) {
    expect(page).toContain('<html lang="fr" data-forge-scheme="dark">')
    expect(page).toContain('<legend>Thème</legend>')
    expect(page).toContain('value="dark" aria-label="Sombre" title="Sombre" aria-pressed="true"')
  } else {
    expect(page).not.toContain('data-forge-scheme')
    expect(page).not.toContain(`action="${endpoint}"`)
  }
})

it('rejects a non-boolean schemeChoice', async () => {
  expect((await runtime({ BRAND: '{"schemeChoice":"true"}' })('/login')).status).toBe(503)
})

it('ships zero-specificity palette selectors that can override the device preference', async () => {
  const style = await (await runtime()('/style.css')).text()
  expect(style).toMatch(
    /@media \(prefers-color-scheme: dark\) \{\s*:where\(:root:not\(\[data-forge-scheme="light"\]\)\)[\s\S]*?:where\(:root\[data-forge-scheme="dark"\]\) \{\s*--forge-page: #14161d;[\s\S]*?:where\(:root\[data-forge-scheme="light"\]\) \{ color-scheme: light \}\s*:where\(:root\[data-forge-scheme="dark"\]\) \{ color-scheme: dark \}/,
  )
})
