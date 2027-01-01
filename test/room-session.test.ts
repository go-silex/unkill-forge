import { env } from 'cloudflare:test'
import { afterEach, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, Browser, formValue, location, manage, navigation, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
afterEach(() => vi.useRealTimers())

const db = (env as unknown as Env).DB
const frame = { ...navigation, 'Sec-Fetch-Dest': 'iframe' }

async function fixture() {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const call = forgeTools(send, await apiAccess(owner))
  for (const slug of ['one', 'two', 'secret'])
    await call('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: `<h1>${slug}</h1>` }],
    })
  await call('set_audience', { slug: 'secret', internalAccess: 'none' })
  return { send, idp, owner, reader: new Browser(send) }
}

// Follows a top-level navigation as one browser does; `host` and `reader` hold the cookies of each origin.
async function open(host: Browser, reader: Browser, path: string | URL) {
  let url = new URL(path, manage)
  let handoffs = 0
  const visited: string[] = []
  for (let hops = 0; hops < 8; hops++) {
    visited.push(url.href)
    const browser = url.origin === manage ? host : reader
    let response = await browser.request(url, { headers: navigation })
    if (url.pathname === '/auth/handoff' && response.status === 200) {
      handoffs++
      const html = await response.text()
      const fields = ['code', 'state', 'nonce', 'return'].map((name) => [name, formValue(html, name)])
      response = await reader.post(`${read}/_forge/session`, Object.fromEntries(fields))
    }
    if (response.status !== 302 && response.status !== 303)
      return { url: url.href, status: response.status, handoffs, visited }
    url = location(response)
  }
  throw new Error(`Too many redirects: ${visited.join(' ')}`)
}

const bootstrap = async (host: Browser, path = '/view/one') =>
  location(await host.request(path, { headers: navigation }))
const startsHandoff = async (reader: Browser, url: URL) => {
  const handoff = location(await reader.request(url, { headers: navigation }))
  expect(handoff.pathname).toBe('/auth/handoff')
  expect(
    atob((handoff.searchParams.get('return') ?? '').replace(/-/g, '+').replace(/_/g, '/')),
  ).not.toContain('_forge_session')
}

it('signs in to the read host once, then opens every document directly with its parameters', async () => {
  const { owner, reader } = await fixture()
  expect(await open(owner, reader, '/view/one')).toMatchObject({
    url: `${manage}/view/one?_forge_room=1`,
    status: 200,
    handoffs: 1,
  })
  for (const query of ['', 'panel=comments&', 'mode=presenter&', 'mode=audience&', 'note=a+b&note=%C3%A9&']) {
    const opened = await open(owner, reader, `/view/two${query && `?${query.slice(0, -1)}`}`)
    expect(opened).toMatchObject({
      url: `${manage}/view/two?${query}_forge_room=1`,
      status: 200,
      handoffs: 0,
    })
    expect(opened.visited.filter((url) => url.includes('_forge_session='))).toHaveLength(1)
  }
  expect((await reader.request(`${read}/_forge/guest/two/`, { headers: frame })).status).toBe(200)
})

it('signs in again after a change of account, and the frame reads as the new one', async () => {
  const { send, idp, owner, reader } = await fixture()
  const colleague = await idp.signedIn(send, 'colleague')
  expect(await open(colleague, reader, '/view/one')).toMatchObject({ status: 200, handoffs: 1 })
  const guest = () => reader.request(`${read}/_forge/guest/secret/`, { headers: frame })
  expect((await guest()).status).toBe(404)

  // The first session is still valid, and its read cookie too.
  expect(await open(owner, reader, '/view/secret')).toMatchObject({ status: 200, handoffs: 1 })
  expect((await guest()).status).toBe(200)
  expect(await open(owner, reader, '/view/one')).toMatchObject({ status: 200, handoffs: 0 })
  expect(await open(colleague, reader, '/view/one')).toMatchObject({ status: 200, handoffs: 1 })
  expect((await guest()).status).toBe(404)
})

it('treats a missing or wrong hint as none, and removes it', async () => {
  const { send, idp, owner, reader } = await fixture()
  await open(owner, reader, '/view/one')
  const valid = await bootstrap(owner)
  expect(location(await reader.request(valid, { headers: navigation })).href).toBe(
    `${manage}/view/one?_forge_room=1`,
  )
  const hint = valid.searchParams.get('_forge_session') ?? ''
  const cookie = decodeURIComponent(reader.cookie('__Host-forge') ?? '')
  const [id, , mac] = cookie.split('.')
  const other = await bootstrap(await idp.signedIn(send, 'colleague'))
  const queries = [
    '',
    '?_forge_session=',
    `?_forge_session=${hint.slice(1)}`,
    `?_forge_session=${id}`,
    `?_forge_session=${mac}`,
    other.search,
  ]
  expect(hint).not.toBe(id)
  for (const query of queries)
    await startsHandoff(reader, new URL(`${read}/_forge/room-session/one/${query}`))

  // The hint alone, in another browser, or in place of the cookie's signature, opens nothing.
  await startsHandoff(new Browser(send), valid)
  const forged = cookie.replace(mac, hint)
  const response = await send(`${read}/_forge/guest/one/`, {
    headers: { ...frame, cookie: `__Host-forge=${forged}` },
  })
  expect(response.status).toBe(404)

  // Only the last hint counts: a valid one typed in the address does not answer for it.
  const wrongLast = new URL(`${read}/_forge/room-session/one/?_forge_session=${hint}&_forge_session=x`)
  expect(location(await reader.request(wrongLast, { headers: navigation })).pathname).toBe('/auth/handoff')
  // Typed by hand, a hint is an ordinary parameter, without effect.
  expect(await open(owner, reader, '/view/one?_forge_session=x&panel=share')).toMatchObject({
    url: `${manage}/view/one?_forge_session=x&panel=share&_forge_room=1`,
    status: 200,
    handoffs: 0,
  })
})

it('keeps a query that starts with a second question mark, with or without a handoff', async () => {
  const { owner, reader } = await fixture()
  for (const handoffs of [1, 0]) {
    const opened = await open(owner, reader, '/view/one??mode=audience&mode=presenter')
    expect(opened).toMatchObject({ status: 200, handoffs })
    expect([...new URL(opened.url).searchParams]).toEqual([
      ['?mode', 'audience'],
      ['mode', 'presenter'],
      ['_forge_room', '1'],
    ])
  }
})

it('keeps a query that just fits the return path, as it was written', async () => {
  const { owner, reader } = await fixture()
  const room = '/_forge/room-session/one/'
  const start = '?mode=presenter&x=~'
  const query = start + 'a'.repeat(8192 - room.length - start.length)
  const handoff = location(
    await reader.request(await bootstrap(owner, `/view/one${query}`), { headers: navigation }),
  )
  const encoded = (handoff.searchParams.get('return') ?? '').replace(/-/g, '+').replace(/_/g, '/')
  expect(atob(encoded)).toBe(room + query)
  const opened = await open(owner, reader, `/view/one${query}`)
  expect(new URL(opened.url).searchParams.get('mode')).toBe('presenter')
  expect(opened).toMatchObject({ status: 200, handoffs: 1 })
})

it('signs in again when the read session is revoked, expired or due for a check', async () => {
  const { owner, idp, send, reader } = await fixture()
  await open(owner, reader, '/view/one')
  const valid = await bootstrap(owner)

  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.now()
  vi.setSystemTime(now + 10 * 60_000)
  await startsHandoff(reader, valid)
  vi.setSystemTime(now + 61 * 60_000)
  await startsHandoff(reader, valid)
  vi.setSystemTime(now)
  expect(location(await reader.request(valid, { headers: navigation })).pathname).toBe('/view/one')

  await db.prepare('UPDATE sessions SET revoked_at = ?').bind(now).run()
  await startsHandoff(reader, valid)

  const again = await idp.signedIn(send, admin)
  expect(await open(again, reader, '/view/one')).toMatchObject({ status: 200, handoffs: 1 })
  const bound = await bootstrap(again)
  expect((await again.post('/logout', {})).status).toBe(303)
  await startsHandoff(reader, bound)
})
