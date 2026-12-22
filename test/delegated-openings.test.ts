import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../src/config'
import { deleteArtefact, publish, renameArtefact, restoreRevision } from '../src/core/artefacts'
import { maintain } from '../src/core/maintenance'
import { openingMs } from '../src/core/revision-expiry'
import { manageHandoff } from '../src/manage/handoff'
import { manageUi } from '../src/manage/ui'
import { read as readHost } from '../src/read'
import { roomSessionMarker } from '../src/reading-room/room-marker'
import { artefact, db, delegated, grantReference } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  runtime,
  setupDelegatedOperations,
  signedIn,
} from './delegated-operation-harness'
import { Browser, formValue, type Handle, location, manage, navigation, read, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const start = Date.now()
const roomPage = `/view/doc?${roomSessionMarker}=1`
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  application.answer = confirm({ groups: ['grp-7'] })
})
afterEach(() => vi.useRealTimers())

const kept: Runtime = { ...runtime, config: { ...runtime.config, revisionRetention: 1 } }
const send: Handle = async (path, init) => {
  const request = new Request(new URL(path, manage), { redirect: 'manual', ...init })
  const url = new URL(request.url)
  if (url.origin === manage && url.pathname === '/auth/handoff') return manageHandoff(request, url, kept)
  if (url.origin === manage) return manageUi.request(request, undefined, kept)
  const ctx = createExecutionContext()
  const response = await readHost(request, url, kept, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

const editor = () => delegated('user-editor', { groups: ['grp-7'] })
async function release(slug: string, revision: number, extra: { path: string; content: string }[] = []) {
  const text = `r${revision}`
  await publish(kept, await editor(), {
    slug,
    mode: 'replace',
    expectedRevision: revision - 1,
    files: [
      { path: 'index.html', content: `<p>${text}</p>` },
      { path: 'page/index.html', content: `<p>page ${text}</p>` },
      { path: 'style.css', content: text },
      { path: 'lazy.css', content: text },
      ...extra,
    ],
  })
}
async function document(slug: string, visibility = 'private') {
  const id = await artefact({ slug, visibility })
  await db.prepare('UPDATE artefacts SET current_revision = 0 WHERE id = ?').bind(id).run()
  await grantReference(id, 'grp-7', 'manager')
  await db
    .prepare(
      `INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES (?, 0, 'founder', 1)`,
    )
    .bind(id)
    .run()
  // The first publication of an existing document: revision 1 on an empty head.
  await db.batch([
    db.prepare('UPDATE artefacts SET current_revision = 1 WHERE id = ?').bind(id),
    db.prepare('UPDATE revisions SET number = 1 WHERE artefact_id = ?').bind(id),
  ])
  await release(slug, 2)
  return id
}

const frame = { ...navigation, 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' }
const resource = (referer?: string, dest = 'style') => ({
  'Sec-Fetch-Mode': 'no-cors',
  'Sec-Fetch-Dest': dest,
  'Sec-Fetch-Site': 'same-origin',
  ...(referer && { Referer: referer }),
})
const go = (browser: Browser, url: string | URL, headers: HeadersInit = navigation) =>
  browser.request(new URL(url, read), { headers })
// Follows redirects within the read origin, as the browser does for one request.
async function load(browser: Browser, url: string | URL, headers: HeadersInit = navigation) {
  let address = new URL(url, read)
  let response = await go(browser, address, headers)
  for (let hops = 0; response.status === 302 && hops < 5; hops++) {
    address = new URL(response.headers.get('location') ?? '', address)
    response = await go(browser, address, headers)
  }
  return { url: address.href, status: response.status, text: await response.text(), response }
}

// Signs in on Manage, then completes the browser-bound handoff to `path`.
async function reader(path: string, id = 'ada') {
  const before = lookups().length
  const { cookie } = await signedIn(id, `user-${id}`)
  const host = new Browser((target, init) => {
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    return send(target, { ...init, headers })
  })
  const browser = new Browser(send)
  const handoff = location(await go(browser, path))
  expect(handoff.pathname).toBe('/auth/handoff')
  const form = await (await host.request(handoff, { headers: navigation })).text()
  const fields = Object.fromEntries(['code', 'state', 'nonce', 'return'].map((n) => [n, formValue(form, n)]))
  const redeemed = await browser.post(`${read}/_forge/session`, fields, read)
  expect(redeemed.status).toBe(303)
  expect(lookups()).toHaveLength(before)
  return { browser, host, cookie }
}
const outcomes = async () => (await audits()).map(({ detail }) => [detail.operation, detail.outcome] as const)
const css = (page: { url: string }, name = 'style.css') => new URL(name, page.url)

describe('a protected opening', () => {
  it('is one lookup, and lets a withdrawn reader finish its resources but not navigate', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/?view=1#part')
    expect(page).toMatchObject({ status: 200, text: '<p>r2</p>' })
    expect(new URL(page.url).pathname).toMatch(/^\/a~2\.\d{13}\.[^/]+\/doc\/$/)
    expect(new URL(page.url).search).toBe('?view=1')
    expect(page.response.headers.get('cache-control')).toBe('private, no-store')
    expect(page.text).not.toContain('a~')

    application.answer = confirm()
    expect(await load(browser, css(page), resource(page.url))).toMatchObject({ status: 200, text: 'r2' })
    expect(lookups()).toHaveLength(1)

    // The address alone: reload, history, another tab, or another page of the document.
    for (const again of [page.url, page.url, '/a/doc/', css(page, 'page/')])
      expect((await load(browser, again)).status).toBe(404)
    expect((await load(browser, css(page, 'page/'), frame)).status).toBe(404)
    expect(lookups()).toHaveLength(6)
    expect(await outcomes()).toEqual([
      ['read.open', 'allowed'],
      ...Array.from({ length: 5 }, () => ['read.open', 'denied']),
    ])
    // Still the same opening, not a new right.
    expect((await load(browser, css(page, 'lazy.css'), resource(page.url))).text).toBe('r2')
  })

  it('keeps parallel tabs on their own revision across URL forms and an alias', async () => {
    const id = await document('doc')
    const { browser } = await reader('/a/doc/')
    const old = await load(browser, '/a/doc/')
    await release('doc', 3)
    const recent = await load(browser, '/a/doc/')
    expect([old.text, recent.text]).toEqual(['<p>r2</p>', '<p>r3</p>'])
    await renameArtefact(kept, await editor(), 'doc', 'moved', id)

    application.answer = confirm()
    for (const [page, text] of [
      [old, 'r2'],
      [recent, 'r3'],
    ] as const) {
      const sheet = await load(browser, css(page), resource(page.url))
      expect(sheet.text).toBe(text)
      // Absolute, alias of the renamed document, and one asked for by the stylesheet itself.
      for (const [url, referer] of [
        ['/a/doc/lazy.css', page.url],
        ['/a/moved/lazy.css', page.url],
        ['/a/moved/lazy.css', sheet.url],
      ])
        expect(await load(browser, url, resource(referer))).toMatchObject({ status: 200, text })
    }
    expect(lookups()).toHaveLength(2)

    // A reload of the older tab opens the head, never its own superseded revision.
    application.answer = confirm({ groups: ['grp-7'] })
    const reloaded = await load(browser, '/a/moved/')
    expect(reloaded.text).toBe('<p>r3</p>')
  })

  it('decides again for another document, session, revision or an unproven request', async () => {
    await document('doc')
    await document('other')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    const { pathname } = new URL(page.url)
    const [, pin] = pathname.split('/')
    application.answer = confirm()

    const refused = async (url: string | URL, headers: Record<string, string>, status = 404) => {
      const before = lookups().length
      expect((await load(browser, url, headers)).status).toBe(status)
      expect(lookups()).toHaveLength(before + 1)
    }
    await refused(`/${pin}/other/style.css`, resource(page.url))
    await refused('/a/other/style.css', resource(page.url))
    await refused(`/${pin.replace('a~2.', 'a~1.')}/doc/style.css`, resource())
    await refused(`/${pin.slice(0, -1)}${pin.endsWith('A') ? 'E' : 'A'}/doc/style.css`, resource())
    // No referrer, incomplete metadata, and a request another origin makes.
    await refused('/a/doc/style.css', resource())
    await refused(css(page), { Accept: '*/*' })
    await refused(css(page), { ...resource(page.url), 'Sec-Fetch-Site': 'same-site' })
    await refused(css(page), { ...resource(page.url), 'Sec-Fetch-Dest': 'iframe' })

    // Without the session that opened it, the reference is worth nothing.
    expect((await load(new Browser(send), css(page), resource(page.url))).status).toBe(401)
    const { browser: colleague } = await reader('/a/doc/', 'bea')
    const before = lookups().length
    expect((await load(colleague, css(page), resource(page.url))).status).toBe(404)
    expect(lookups()).toHaveLength(before + 1)
  })

  it('serves an unproven request at the head under its own decision', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    await release('doc', 3)
    expect(await load(browser, css(page), { Accept: '*/*' })).toMatchObject({ status: 200, text: 'r3' })
    expect(await load(browser, '/a/doc/style.css', resource())).toMatchObject({ status: 200, text: 'r3' })
    // An unproven directory address and its target are two requests, hence two decisions.
    expect(await load(browser, '/a/doc/page', { Accept: 'text/html' })).toMatchObject({
      url: `${read}/a/doc/page/`,
      text: '<p>page r3</p>',
    })
    expect(await load(browser, '/a/doc/page')).toMatchObject({ status: 200, text: '<p>page r3</p>' })
    expect(lookups()).toHaveLength(6)
  })

  it('refuses requests whose answer could serve a later navigation', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    for (const url of ['/a/doc/', page.url]) {
      expect((await load(browser, url, { ...navigation, 'Sec-Purpose': 'prefetch' })).status).toBe(403)
      expect((await load(browser, url, resource(page.url, 'serviceworker'))).status).toBe(403)
    }
    expect(lookups()).toHaveLength(1)
  })

  it('lasts at most its lifetime, never renewed by use', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    application.answer = confirm()
    for (const at of [openingMs / 2, openingMs - 1]) {
      vi.setSystemTime(start + at)
      expect((await load(browser, css(page), resource(page.url))).status).toBe(200)
    }
    vi.setSystemTime(start + openingMs)
    expect((await load(browser, css(page), resource(page.url))).status).toBe(404)
    expect(lookups()).toHaveLength(2)
  })

  it('ends with its session and with its document', async () => {
    const id = await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    await deleteArtefact(kept, await editor(), 'doc', id)
    expect((await load(browser, css(page), resource(page.url))).status).toBe(404)
    await db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(id).run()
    expect((await load(browser, css(page), resource(page.url))).status).toBe(200)
    await db.prepare('UPDATE sessions SET revoked_at = 1').run()
    expect((await load(browser, css(page), resource(page.url))).status).toBe(401)
    expect(lookups()).toHaveLength(1)
  })

  it('reports an unavailable application without a fallback', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    application.answer = () => 'fail'
    const page = await load(browser, '/a/doc/')
    expect(page.status).toBe(503)
    expect(page.response.headers.get('Retry-After')).toBe('5')
    expect(await outcomes()).toEqual([['read.open', 'unavailable']])
  })

  it('leaves public delivery without an actor', async () => {
    await document('open', 'public')
    const visitor = new Browser(send)
    expect(await load(visitor, '/a/open/')).toMatchObject({ status: 200, url: `${read}/a/open/` })
    expect((await load(visitor, '/a/open/style.css', resource(`${read}/a/open/`))).text).toBe('r2')
    expect(lookups()).toHaveLength(0)
  })
})

describe('the reading room', () => {
  it('decides once for the page and once for the frame and its document', async () => {
    await document('doc')
    const { browser, host } = await reader('/a/doc/')
    // The round trip names no document state, so it makes no lookup.
    const trip = await host.request('/view/doc', { headers: navigation })
    expect(location(trip).href).toBe(`${read}/_forge/room-session/doc/`)
    expect(location(await host.request('/view/missing', { headers: navigation })).pathname).toBe(
      '/_forge/room-session/missing/',
    )
    expect(lookups()).toHaveLength(0)
    const room = await host.request(roomPage, { headers: navigation })
    expect(room.status).toBe(200)

    const guest = await load(browser, '/_forge/guest/doc/', frame)
    expect(guest.text).toContain('data-revision="2"')
    const src = /<iframe[^>]* src="([^"]+)"/.exec(guest.text)?.[1] ?? ''
    await release('doc', 3)
    application.answer = confirm()
    const framed = await load(browser, src, frame)
    expect(framed).toMatchObject({ url: src, status: 200, text: '<p>r2</p>' })
    expect((await load(browser, css(framed), resource(framed.url))).text).toBe('r2')
    expect(lookups()).toHaveLength(2)
    expect((await load(browser, src, frame)).status).toBe(404)
    expect((await load(browser, '/_forge/guest/doc/', frame)).status).toBe(404)
    expect((await host.request(roomPage, { headers: navigation })).status).toBe(404)
    expect(await outcomes()).toEqual([
      ['manage.room', 'allowed'],
      ['read.room', 'allowed'],
      ['read.open', 'denied'],
      ['read.room', 'denied'],
      ['manage.room', 'denied'],
    ])
  })
})

describe('retention of one revision', () => {
  const numbers = async (id: string) => {
    const { results } = await db
      .prepare('SELECT number FROM revisions WHERE artefact_id = ? ORDER BY number')
      .bind(id)
      .all<{ number: number }>()
    return results.map(({ number }) => number)
  }

  it('keeps an open revision through publication and the sweep, then reclaims it', async () => {
    const id = await document('doc')
    // An old revision replaced only now is not expired: its age proves nothing.
    await db.prepare('UPDATE revisions SET created_at = 1 WHERE artefact_id = ?').bind(id).run()
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    const superseded = start + 1000
    vi.setSystemTime(superseded)
    await release('doc', 3)
    await maintain(kept, Date.now())
    expect(await numbers(id)).toEqual([2, 3])
    expect((await load(browser, css(page), resource(page.url))).text).toBe('r2')
    // Showing and reusing revisions keep the count alone.
    await expect(restoreRevision(kept, await editor(), 'doc', 2)).rejects.toMatchObject({ code: 'not_found' })

    for (const [at, left] of [
      [openingMs - 1, [2, 3]],
      [openingMs, [2, 3]],
      [openingMs + 1, [3]],
    ] as const) {
      vi.setSystemTime(superseded + at)
      await maintain(kept, Date.now())
      expect(await numbers(id)).toEqual(left)
    }
  })

  it('uses the same threshold in the publication batch', async () => {
    const id = await document('doc')
    vi.setSystemTime(start + 1000)
    await release('doc', 3)
    vi.setSystemTime(start + 1000 + openingMs)
    await release('doc', 4)
    expect(await numbers(id)).toEqual([2, 3, 4])
    vi.setSystemTime(start + 1001 + openingMs)
    await release('doc', 5)
    expect(await numbers(id)).toEqual([3, 4, 5])
  })
})
