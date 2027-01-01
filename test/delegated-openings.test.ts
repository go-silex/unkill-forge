import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configuration, type Runtime } from '../src/config'
import {
  deleteArtefact,
  publish,
  renameArtefact,
  restoreDeletedArtefact,
  restoreRevision,
  setRedirects,
  setVisibility,
} from '../src/core/artefacts'
import { hashSecret } from '../src/core/index'
import { maintain } from '../src/core/maintenance'
import { openingMs } from '../src/core/revision-expiry'
import { roomSessionMarker } from '../src/reading-room/room-marker'
import { artefact, db, delegated, grantReference } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  environment,
  lookups,
  setupDelegatedOperations,
  signedIn,
} from './delegated-operation-harness'
import {
  Browser,
  formValue,
  type Handle,
  location,
  manage,
  navigation,
  read,
  setupStorage,
  runtime as worker,
} from './http'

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

// The browser enters through the Worker; `kept` is the same installation for calls to the core.
const env = { ...environment, REVISION_RETENTION: '1' }
const config = configuration(env)
if (!config) throw new Error('Expected the Worker to admit the delegated configuration')
const kept: Runtime = { config, env }
const enter = worker(env)
const send: Handle = (path, init) => enter(path, { redirect: 'manual', ...init })

const editor = () => delegated('user-editor', { groups: ['grp-7'] })
const administrator = () => delegated('user-admin', { administration: { global: true, scopes: [] } })
async function release(slug: string, revision: number) {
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
      { path: 'docs/main.css', content: `main ${text}` },
    ],
  })
  // The database stamps a revision with its own clock; these tests drive the time themselves.
  await db.prepare('UPDATE revisions SET created_at = ? WHERE number = ?').bind(Date.now(), revision).run()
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

// An administrator's redirect, here into a folder of the document.
const alias = (from: string, id: string, path = 'docs/') =>
  db
    .prepare(
      `INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
      VALUES (?, ?, ?, ?, 1, 'founder')`,
    )
    .bind(from, from.split('/')[2], id, path)
    .run()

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

function signedHost(cookie: string) {
  return new Browser((target, init) => {
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    return send(target, { ...init, headers })
  })
}

// A browser of its own on the read origin, for whoever is signed in on Manage.
async function arrive(host: Browser, path: string, browser = new Browser(send)) {
  const handoff = location(await go(browser, path))
  expect(handoff.pathname).toBe('/auth/handoff')
  const form = await (await host.request(handoff, { headers: navigation })).text()
  const fields = Object.fromEntries(['code', 'state', 'nonce', 'return'].map((n) => [n, formValue(form, n)]))
  const redeemed = await browser.post(`${read}/_forge/session`, fields, read)
  expect(redeemed.status).toBe(303)
  return browser
}

// Signs in on Manage, then completes the browser-bound handoff to `path`.
async function reader(path: string, id = 'ada') {
  const before = lookups().length
  const { cookie } = await signedIn(id, `user-${id}`)
  const host = signedHost(cookie)
  const browser = await arrive(host, path)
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
    expect(new URL(page.url).pathname).toMatch(/^\/a~\d{13}\.[^/.]{22}\.doc\/doc\/$/)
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
    // After a withdrawal, each tab still finishes its own revision.
    application.answer = confirm()
    for (const [page, text] of [
      [old, 'r2'],
      [recent, 'r3'],
    ] as const)
      for (const url of [css(page), '/a/doc/lazy.css', '/a/moved/lazy.css'])
        expect(await load(browser, url, resource(page.url))).toMatchObject({ status: 200, text })
    // One lookup for each of the two loads, none for their files.
    expect(lookups()).toHaveLength(2)

    // A reload of the older tab opens the head, never its own superseded revision.
    application.answer = confirm({ groups: ['grp-7'] })
    const reloaded = await load(browser, '/a/moved/')
    expect(reloaded.text).toBe('<p>r3</p>')
    // The tab it was reloaded beside still finishes, absolute addresses included.
    expect((await load(browser, '/a/doc/lazy.css', resource(old.url))).text).toBe('r2')
  })

  it("is one session's, not one page's: any tab reads that revision for 300 seconds, and nothing else", async () => {
    await document('doc')
    await document('private')
    await document('public', 'public')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    // Another page of the same session, loaded since: private, then public.
    const others = [await load(browser, '/a/private/'), await load(browser, '/a/public/')]
    await release('doc', 3)
    application.answer = confirm()
    const before = lookups().length
    vi.setSystemTime(start + openingMs - 1)
    // Files the page never asked for included, whichever page asks and whatever it says of itself.
    for (const referer of [...others.map(({ url }) => url), page.url, undefined])
      for (const name of ['style.css', 'lazy.css', 'page/'])
        expect(await load(browser, css(page, name), resource(referer))).toMatchObject({
          status: 200,
          text: name === 'page/' ? '<p>page r2</p>' : 'r2',
        })
    expect(lookups()).toHaveLength(before)

    // No navigation, other revision or other document, from any of these pages.
    for (const [url, headers] of [
      [page.url, navigation],
      [css(page, 'page/'), frame],
      ['/a/doc/', navigation],
      ['/a/doc/style.css', resource()],
      ['/a/private/style.css', resource(page.url)],
      [css(page, '../private/style.css'), resource(page.url)],
    ] as const)
      expect((await load(browser, url, headers)).status).toBe(404)
    expect(lookups()).toHaveLength(before + 6)

    // Use never renewed it: at 300 seconds the same request needs a decision again.
    vi.setSystemTime(start + openingMs)
    expect((await load(browser, css(page), resource(page.url))).status).toBe(404)
    expect(lookups()).toHaveLength(before + 7)
  })

  it('follows an alias to its destination, where relative URLs resolve', async () => {
    const id = await document('doc')
    await alias('/a/legacy/published/', id)
    const other = await document('other')
    await alias('/a/elsewhere/', other)
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    const [, pin] = new URL(page.url).pathname.split('/')
    await release('doc', 3)
    const imported = async () => {
      const sheet = await load(browser, '/a/legacy/published/main.css?v=1', resource(page.url))
      expect(sheet).toMatchObject({
        status: 200,
        text: 'main r2',
        url: `${read}/${pin}/doc/docs/main.css?v=1`,
      })
      return load(browser, css(sheet, '../style.css'), resource(sheet.url))
    }
    expect((await imported()).text).toBe('r2')
    application.answer = confirm()
    expect((await imported()).text).toBe('r2')
    expect(lookups()).toHaveLength(1)
    // The redirect is no renewal: at 300 seconds the alias is refused before it says where it leads.
    vi.setSystemTime(start + openingMs)
    expect(await load(browser, '/a/legacy/published/main.css', resource(page.url))).toMatchObject({
      status: 404,
      url: `${read}/${pin}/legacy/published/main.css`,
    })

    // Outside an opening, the alias and its destination each decide.
    application.answer = confirm({ groups: ['grp-7'] })
    for (const [headers, url] of [
      [resource(page.url), `${read}/${pin}/other/docs/main.css`],
      [resource(`${read}/a/other/`), `${read}/a/other/docs/main.css`],
    ] as const) {
      const before = lookups().length
      const sheet = await load(browser, '/a/elsewhere/main.css', headers)
      expect(sheet).toMatchObject({ status: headers.Referer === page.url ? 200 : 409, url })
      expect(lookups()).toHaveLength(before + 2)
    }
    const opened = await load(browser, '/a/elsewhere/')
    expect(opened.url).toMatch(/\/a~[^/]+\.other\/other\/docs\/$/)
  })

  it('leaves a public neighbour to its address, whatever became of the opening', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    await document('public', 'public')
    application.answer = () => 'fail'
    const neighbour = (from: Browser, referer?: string) =>
      load(from, new URL('../public/style.css', page.url), resource(referer))
    const served = { status: 200, text: 'r2', url: `${read}/a/public/style.css` }
    expect(await neighbour(browser, page.url)).toMatchObject(served)
    vi.setSystemTime(start + openingMs)
    // Published since the page opened: its revision is no concern of this page.
    await release('public', 3)
    for (const referer of [page.url, undefined])
      expect(await neighbour(browser, referer)).toMatchObject({ ...served, text: 'r3' })
    expect(await neighbour(new Browser(send))).toMatchObject({ ...served, text: 'r3' })
    expect(lookups()).toHaveLength(1)
  })

  it('gives a readable private neighbour its own decision, at its own head', async () => {
    await document('doc')
    await document('other')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    vi.setSystemTime(start + 1000)
    await release('other', 3)
    for (const url of ['/a/other/style.css', css(page, '../other/style.css')])
      expect(await load(browser, url, resource(page.url))).toMatchObject({ status: 200, text: 'r3' })
    expect(lookups()).toHaveLength(3)
  })

  it('answers a private neighbour like a missing one, redirects included', async () => {
    await document('doc')
    const secret = await document('secret')
    await renameArtefact(kept, await editor(), 'secret', 'renamed', secret)
    await alias('/a/folder/', secret)
    await alias('/a/deeper/one/', secret)
    await document('public', 'public')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    application.answer = confirm()
    // Every hop a script could count, for a document this reader may not see and for one that is not there.
    const trace = async (
      url: string,
      slug: string,
      referer?: string,
      headers: HeadersInit = resource(referer),
    ) => {
      const hops = []
      let address = new URL(url, read)
      for (;;) {
        const response = await go(browser, address, headers)
        hops.push([response.status, address.pathname.replaceAll(slug, '<slug>')])
        const next = response.headers.get('location')
        if (response.status !== 302 || !next || hops.length > 5) return hops
        address = new URL(next, address)
      }
    }
    const [, pin] = new URL(page.url).pathname.split('/')
    // A page may give itself any address of this origin, so also one that claims the hidden document.
    const forged = (slug: string) => `/${pin.replace(/doc$/, slug)}`
    for (const [answer, status] of [
      [confirm(), 404],
      [() => 'fail' as const, 503],
    ] as const) {
      application.answer = answer
      for (const ask of [
        (slug: string) => trace(css(page, `../${slug}/style.css`).href, slug, page.url),
        (slug: string) => trace(`/a/${slug}/style.css`, slug, page.url),
        (slug: string) => trace(`/a/${slug}/style.css`, slug, `${read}/a/public/`),
        (slug: string) => trace(`/a/${slug}/style.css`, slug, `${read}${forged(slug)}/${slug}/`),
        (slug: string) => trace(`/a/${slug}/style.css`, slug, `${read}${forged('renamed')}/renamed/`),
        (slug: string) => trace(`${forged(slug)}/${slug}/style.css`, slug),
        (slug: string) => trace(`${forged('renamed')}/${slug}/style.css`, slug),
      ]) {
        const absent = await ask('missing')
        expect(absent.at(-1)?.[0]).toBe(status)
        // An alias, whatever its shape, says no more than the current slug.
        for (const slug of ['secret', 'folder', 'deeper']) expect(await ask(slug)).toEqual(absent)
      }
      // Valid as asked for, the second too long once an alias adds its folder.
      for (const path of ['one/main.css', `one/${'x'.repeat(508)}`])
        for (const at of ['/a', `/${pin}`, forged('renamed')])
          for (const headers of [resource(page.url), navigation, { Accept: 'text/html' }]) {
            // A navigation ends at a new random address: compare its shape.
            const ask = async (slug: string) =>
              (await trace(`${at}/${slug}/${path}`, slug, undefined, headers)).map(([code, to]) => [
                code,
                String(to).replace(/a~[^/]+/, 'a~'),
              ])
            const absent = await ask('missing')
            expect(absent.at(-1)?.[0]).toBe(status)
            for (const slug of ['folder', 'deeper']) expect(await ask(slug)).toEqual(absent)
          }
    }
  })

  it('shows nothing of a private revision because the document became public', async () => {
    const id = await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    vi.setSystemTime(start + 1000)
    await setVisibility(kept, await editor(), 'doc', 'public', id)
    await release('doc', 3)
    application.answer = confirm()
    // The opening itself finishes; the address alone gives neither its revision nor a mix with the next.
    expect((await load(browser, css(page), resource(page.url))).text).toBe('r2')
    await document('other')
    const { browser: colleague } = await reader('/a/other/', 'bea')
    for (const other of [colleague, new Browser(send)])
      expect(await load(other, css(page), resource(page.url))).toMatchObject({ status: 409, text: '' })
    vi.setSystemTime(start + openingMs)
    expect(await load(browser, css(page), resource(page.url))).toMatchObject({ status: 409, text: '' })
    // A load goes to the public address, at the head.
    expect(await load(browser, page.url)).toMatchObject({
      text: expect.stringContaining('<p>r3</p>'),
      url: `${read}/a/doc/`,
    })
    expect(lookups()).toHaveLength(1)
  })

  // ADR-0002 §5 leaves public addresses at the current head, and go-silex/unkill-forge#310 covers private
  // documents. While the document is public, its canonical address owes nothing to the opening.
  it('has no part in the public address of its document, and resumes when that address is private', async () => {
    const id = await document('doc')
    await document('private')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    await release('doc', 3)
    application.answer = confirm()
    const anonymous = new Browser(send)
    const linked = () => load(browser, css(page), resource(page.url))
    const absolute = (from: Browser, referer?: string) => load(from, '/a/doc/style.css', resource(referer))
    const direct = async (from: Browser, referer?: string) => {
      const response = await go(from, '/a/doc/style.css', resource(referer))
      const headers = [...response.headers].filter(([name]) => name !== 'date')
      return { status: response.status, headers, text: await response.text() }
    }
    const pinned = { status: 200, text: 'r2', url: css(page).href }
    // Private: both forms are files of the opening, and nobody gets this address without one.
    const isPrivate = async () => {
      const before = lookups().length
      expect(await linked()).toMatchObject(pinned)
      expect(await absolute(browser, page.url)).toMatchObject(pinned)
      expect(lookups()).toHaveLength(before)
      expect((await absolute(browser)).status).toBe(404)
      expect(lookups()).toHaveLength(before + 1)
      expect((await absolute(anonymous)).status).toBe(401)
      expect(lookups()).toHaveLength(before + 1)
    }
    await isPrivate()

    await setVisibility(kept, await editor(), 'doc', 'public', id)
    const before = lookups().length
    expect(await linked()).toMatchObject(pinned)
    // The same bytes and headers with the opening, without it and without any session.
    const answer = await direct(anonymous)
    expect(answer).toMatchObject({ status: 200, text: 'r3' })
    for (const [from, referer] of [
      [browser, page.url],
      [browser, undefined],
      [anonymous, page.url],
    ] as const)
      expect(await direct(from, referer)).toEqual(answer)
    expect(lookups()).toHaveLength(before)
    // The opening gives nothing else: not the next revision at its address, nor another document.
    expect((await load(anonymous, css(page), resource(page.url))).text).not.toBe('r2')
    expect((await load(browser, '/a/private/style.css', resource(page.url))).status).toBe(404)

    await setVisibility(kept, await editor(), 'doc', 'private', id)
    await isPrivate()
  })

  it('announces the revision each load shows, with or without Fetch Metadata', async () => {
    await document('doc')
    await document('public', 'public')
    const { browser } = await reader('/a/doc/')
    const shown = async (path: string, headers: HeadersInit) =>
      (await load(browser, path, headers)).response.headers.get('server-timing')
    for (const revision of [2, 3]) {
      if (revision === 3) for (const slug of ['doc', 'public']) await release(slug, 3)
      for (const path of ['/a/doc/', '/a/public/'])
        for (const headers of [frame, { Accept: 'text/html' }])
          expect(await shown(path, headers)).toBe(`forge-revision;desc="${revision}"`)
    }
  })

  it('ends racing openings of one address together, and never picks between their revisions', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const address = new URL(location(await go(browser, '/a/doc/')).pathname, read)
    const headers = { ...navigation, cookie: browser.cookieHeader() }
    const first = await send(address, { headers })
    vi.setSystemTime(start + 30_000)
    await release('doc', 3)
    const second = await send(address, { headers })
    expect([await first.text(), await second.text()]).toEqual(['<p>r2</p>', '<p>r3</p>'])
    const cookie = [
      browser.cookieHeader(),
      ...[first, second].flatMap((response) =>
        response.headers
          .getSetCookie()
          .filter((value) => value.startsWith('__Secure-forge-open-'))
          .map((value) => value.split(';', 1)[0]),
      ),
    ].join('; ')
    const sheet = () => send(css({ url: address.href }), { headers: { ...resource(address.href), cookie } })
    for (const elapsed of [30_000, openingMs - 1, openingMs, openingMs + 1]) {
      vi.setSystemTime(start + elapsed)
      expect((await sheet()).status).toBe(409)
    }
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
    // Any other address, even one character away.
    const near = pin.replace(/.(?=\.doc$)/, (last) => (last === 'A' ? 'E' : 'A'))
    await refused(`/${near}/doc/style.css`, resource(page.url))
    // No address, incomplete metadata, and a request another origin makes.
    await refused('/a/doc/style.css', resource())
    await refused(css(page), { Accept: '*/*' })
    await refused(css(page), { ...resource(page.url), 'Sec-Fetch-Site': 'same-site' })
    await refused(css(page), { ...resource(page.url), 'Sec-Fetch-Dest': 'iframe' })

    // Without the session that opened it, the reference is worth nothing.
    expect((await load(new Browser(send), css(page), resource(page.url))).status).toBe(401)
    // Another person, then the same one signed in again, even with the opening's own cookies.
    const opening = browser.cookieHeader().split('; ')
    const colleague = (await reader('/a/doc/', 'bea')).browser
    await db
      .prepare(
        `INSERT INTO sessions (id_hash, member_id, provider, subject, auth_time, created_at, validated_at,
          expires_at, generation)
        SELECT ?, member_id, provider, subject, auth_time, created_at, validated_at, expires_at, generation
        FROM sessions WHERE member_id = 'ada'`,
      )
      .bind(await hashSecret('second'))
      .run()
    const again = await arrive(signedHost('__Host-forge-session=second'), '/a/doc/')
    for (const elsewhere of [colleague, again]) {
      const session = elsewhere.cookieHeader().split('; ')
      const names = session.map((cookie) => cookie.split('=')[0])
      const cookie = [...session, ...opening.filter((value) => !names.includes(value.split('=')[0]))].join(
        '; ',
      )
      expect(cookie).toContain('__Secure-forge-open-')
      const before = lookups().length
      expect((await send(css(page), { headers: { ...resource(page.url), cookie } })).status).toBe(404)
      expect(lookups()).toHaveLength(before + 1)
    }
  })

  it('decides each of two racing loads of one address', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const address = new URL(location(await go(browser, '/a/doc/')).pathname, read)
    expect(lookups()).toHaveLength(0)
    // Both loads leave before either answer can set or clear anything in the browser.
    const headers = { ...navigation, cookie: browser.cookieHeader() }
    const first = await send(address, { headers })
    expect([first.status, await first.text()]).toEqual([200, '<p>r2</p>'])
    application.answer = confirm()
    expect((await send(address, { headers })).status).toBe(404)
    expect(lookups()).toHaveLength(2)

    // An address never loaded stops being one after a minute.
    application.answer = confirm({ groups: ['grp-7'] })
    const unused = new URL(location(await go(browser, '/a/doc/')).pathname, read)
    vi.setSystemTime(start + 60_001)
    const late = await go(browser, unused)
    expect([late.status, location(late).pathname]).toEqual([302, '/a/doc/'])
  })

  it('answers a refused document as a missing one', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    for (const [answer, status] of [
      [confirm(), 404],
      [() => 'fail' as const, 503],
    ] as const) {
      application.answer = answer
      for (const headers of [navigation, resource()])
        for (const slug of ['doc', 'missing'])
          expect(await load(browser, `/a/${slug}/`, headers)).toMatchObject({
            status,
            url: expect.stringMatching(headers === navigation ? `/a~[^/]+/${slug}/$` : `/a/${slug}/$`),
          })
    }
    expect((await load(new Browser(send), '/a/missing/')).status).toBe(404)
  })

  it('never answers an open page from another revision', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    vi.setSystemTime(start + 1000)
    const page = await load(browser, '/a/doc/')
    // A page that hides its referrer gets its files while its revision is certain.
    expect(await load(browser, css(page), resource())).toMatchObject({ status: 200, text: 'r2' })
    vi.setSystemTime(start + 2000)
    await release('doc', 3)
    // Its own address still tells which revision it shows; an absolute one alone does not.
    expect((await load(browser, css(page), resource())).text).toBe('r2')
    expect((await load(browser, '/a/doc/style.css', resource())).status).toBe(409)
    // A fragment is a file like any other, whatever its type.
    expect((await load(browser, '/a/doc/page/', { Accept: '*/*' })).status).toBe(409)
    expect((await load(browser, '/a/doc/style.css', { Accept: '*/*' })).status).toBe(409)
    // Another document's page shows no revision of this one.
    expect((await load(browser, '/a/doc/style.css', resource(`${read}/a/other/`))).status).toBe(409)
    await document('other', 'public')
    expect((await load(browser, '/a/doc/style.css', resource(`${read}/a/other/`))).text).toBe('r3')

    // Past every opening of the replaced revision, only an address older than the head still tells.
    vi.setSystemTime(start + 2001 + openingMs)
    expect((await load(browser, '/a/doc/style.css', resource())).text).toBe('r3')
    expect((await load(browser, css(page), resource(page.url))).status).toBe(409)
  })

  it('serves a page to a browser that sends no metadata under its own decision', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    await release('doc', 3)
    // A directory address without its slash and its target are two loads, hence two decisions.
    expect(await load(browser, '/a/doc/page', { Accept: 'text/html' })).toMatchObject({
      url: `${read}/a/doc/page/`,
      text: '<p>page r3</p>',
    })
    expect(await load(browser, '/a/doc/page')).toMatchObject({ status: 200, text: '<p>page r3</p>' })
    expect(lookups()).toHaveLength(4)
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

  it('ends with its session', async () => {
    await document('doc')
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    expect((await load(browser, css(page), resource(page.url))).status).toBe(200)
    await db.prepare('UPDATE sessions SET revoked_at = 1').run()
    expect((await load(browser, css(page), resource(page.url))).status).toBe(401)
    expect(lookups()).toHaveLength(1)
  })

  // The clock stands still: the opening, the deletion and the restore share one instant.
  it('ends for good with its document, which a restore brings back without it', async () => {
    const id = await document('doc')
    await document('other')
    const { browser } = await reader('/a/doc/')
    const opened = start + 1000
    vi.setSystemTime(opened)
    const page = await load(browser, '/a/doc/')
    const other = await load(browser, '/a/other/')
    const style = (from: { url: string }) => load(browser, css(from), resource(from.url))
    await deleteArtefact(kept, await editor(), 'doc', id)
    expect((await style(page)).status).toBe(404)
    await restoreDeletedArtefact(kept, await administrator(), 'doc', id)
    expect(lookups()).toHaveLength(3)

    // Withdrawn, the reader gets nothing more; still allowed, the file is a decision of its own.
    application.answer = confirm()
    expect((await style(page)).status).toBe(404)
    expect(lookups()).toHaveLength(4)
    expect(await style(other)).toMatchObject({ status: 200, text: 'r2' })
    expect(lookups()).toHaveLength(4)
    application.answer = confirm({ groups: ['grp-7'] })
    expect(await style(page)).toMatchObject({ status: 200, text: 'r2' })
    expect(lookups()).toHaveLength(5)

    // A new opening of the restored document is an ordinary one.
    const again = await load(browser, '/a/doc/')
    expect(again.status).toBe(200)
    expect(lookups()).toHaveLength(6)
    application.answer = confirm()
    await release('doc', 3)
    await renameArtefact(kept, await editor(), 'doc', 'renamed')
    await renameArtefact(kept, await editor(), 'renamed', 'doc')
    vi.setSystemTime(opened + openingMs - 1)
    expect(await style(again)).toMatchObject({ status: 200, text: 'r2' })
    expect(await style(other)).toMatchObject({ status: 200, text: 'r2' })
    expect(lookups()).toHaveLength(6)

    // Each deletion ends the openings before it.
    await deleteArtefact(kept, await editor(), 'doc', id)
    await restoreDeletedArtefact(kept, await administrator(), 'doc', id)
    expect((await style(again)).status).toBe(404)
    expect(lookups()).toHaveLength(7)
  })

  it('does not outlast a deletion made during its decision', async () => {
    const id = await document('doc')
    const { browser } = await reader('/a/doc/')
    application.during = async () => {
      application.during = undefined
      await deleteArtefact(kept, await editor(), 'doc', id)
      await restoreDeletedArtefact(kept, await administrator(), 'doc', id)
    }
    const page = await load(browser, '/a/doc/')
    expect(page.status).toBe(200)
    application.answer = confirm()
    expect((await load(browser, css(page), resource(page.url))).status).toBe(404)
    expect(lookups()).toHaveLength(2)
  })

  it.each([
    ['withdrawn', confirm(), 404],
    ['still allowed', confirm({ groups: ['grp-7'] }), 200],
  ])(
    'decides again when a deletion lands while it looks for a file: reader %s',
    async (_, answer, status) => {
      const id = await document('doc')
      vi.setSystemTime(start + 1000)
      const { browser } = await reader('/a/doc/')
      const page = await load(browser, '/a/doc/')
      application.answer = answer
      const prepare = db.prepare.bind(db)
      let raced = false
      const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
        const statement = prepare(sql)
        if (raced || !/FROM files\s+WHERE artefact_id = \?1 AND revision = \?2/.test(sql)) return statement
        raced = true
        const first = async (values: unknown[]) => {
          await deleteArtefact(kept, await editor(), 'doc', id)
          await restoreDeletedArtefact(kept, await administrator(), 'doc', id)
          return statement.bind(...values).first()
        }
        return { bind: (...values: unknown[]) => ({ first: () => first(values) }) } as never
      })
      const style = await load(browser, css(page), resource(page.url)).finally(() => spy.mockRestore())
      expect(raced).toBe(true)
      expect(style.status).toBe(status)
      expect(lookups()).toHaveLength(2)
    },
  )

  it('knows its own document after another one takes its address', async () => {
    const id = await document('doc')
    await alias('/a/sheets/', id)
    vi.setSystemTime(start + 1000)
    const { browser } = await reader('/a/doc/')
    const page = await load(browser, '/a/doc/')
    const sheet = () => load(browser, '/a/sheets/main.css', resource(page.url))
    expect((await sheet()).text).toBe('main r2')
    await deleteArtefact(kept, await editor(), 'doc', id)
    await restoreDeletedArtefact(kept, await administrator(), 'doc', id)
    // Allowed again by a new decision, while its revision is still the head.
    expect(await sheet()).toMatchObject({ status: 200, text: 'main r2' })
    vi.setSystemTime(start + 2000)
    await release('doc', 3)
    await renameArtefact(kept, await editor(), 'doc', 'moved')
    await setRedirects(kept, await administrator(), { add: [], remove: ['/a/doc/'] })
    await document('doc')
    expect(await sheet()).toMatchObject({ status: 409, text: '' })
    // The address names its new holder too: published since, it may have a page of its own there.
    expect(await load(browser, '/a/doc/style.css', resource(page.url))).toMatchObject({ status: 409 })
    expect(await load(browser, '/a/doc/')).toMatchObject({ status: 200, text: '<p>r2</p>' })
    expect(await load(browser, '/a/moved/')).toMatchObject({ status: 200, text: '<p>r3</p>' })
    application.answer = confirm()
    expect((await sheet()).status).toBe(404)
  })

  it.each(['private', 'public'] as const)(
    'keeps a page to its revision once another session opens a neighbour there: %s',
    async (visibility) => {
      const id = await document('doc')
      await alias('/a/sheets/', id)
      await document('other')
      await document('aside')
      vi.setSystemTime(start + 1000)
      const { browser } = await reader('/a/doc/')
      const page = await load(browser, '/a/doc/')
      await db.prepare("UPDATE sessions SET revoked_at = 1 WHERE member_id = 'ada'").run()
      const { cookie } = await signedIn('bea', 'user-bea')
      await arrive(signedHost(cookie), '/a/other/', browser)
      vi.setSystemTime(start + 2000)
      const other = await load(browser, css(page, '../other/'))
      expect(other).toMatchObject({ status: 200, url: css(page, '../other/').href })
      if (visibility === 'public') await setVisibility(kept, await editor(), 'doc', 'public', id)
      vi.setSystemTime(start + 3000)
      for (const slug of ['doc', 'other', 'aside']) await release(slug, 3)

      const sheets = [css(page), css(page, '../sheets/main.css')]
      for (const sheet of sheets)
        expect(await load(browser, sheet, resource(page.url))).toMatchObject({ status: 409, text: '' })
      // Each neighbour keeps its own rule: the opened one its revision, the other its own decision.
      expect((await load(browser, css(other), resource(other.url))).text).toBe('r2')
      expect(await load(browser, css(page, '../aside/style.css'), resource(page.url))).toMatchObject({
        status: 200,
        text: 'r3',
      })
      // The address allows nothing: a withdrawn reader finishes only what this session opened.
      application.answer = confirm()
      for (const sheet of sheets)
        expect((await load(browser, sheet, resource(page.url))).status).toBe(
          visibility === 'public' ? 409 : 404,
        )
      expect((await load(browser, css(other), resource(other.url))).text).toBe('r2')
    },
  )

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
  it('decides once for each page it loads, and the framed document finishes its own', async () => {
    await document('doc')
    const { browser, host } = await reader('/a/doc/')
    // The round trip names no document state, so it makes no lookup.
    const trip = await host.request('/view/doc', { headers: navigation })
    const absent = await host.request('/view/missing', { headers: navigation })
    expect(location(trip).origin + location(trip).pathname).toBe(`${read}/_forge/room-session/doc/`)
    expect(location(absent).pathname).toBe('/_forge/room-session/missing/')
    expect(location(absent).search).toBe(location(trip).search)
    // With this session already bound, the read host returns at once, for any slug.
    for (const [bound, slug] of [
      [trip, 'doc'],
      [absent, 'missing'],
    ] as const)
      expect(location(await go(browser, location(bound))).href).toBe(
        `${manage}/view/${slug}?${roomSessionMarker}=1`,
      )
    // Another account signs in on Manage: the read session of the first one does not answer for it.
    const second = signedHost((await signedIn('bob', 'user-bob')).cookie)
    const other = location(await second.request('/view/doc', { headers: navigation }))
    expect(location(await go(browser, other)).pathname).toBe('/auth/handoff')
    expect(lookups()).toHaveLength(0)
    const room = await host.request(roomPage, { headers: navigation })
    expect(room.status).toBe(200)

    const guest = await load(browser, '/_forge/guest/doc/', frame)
    expect(guest.text).toContain('data-revision="2"')
    const src = /<iframe[^>]* src="([^"]+)"/.exec(guest.text)?.[1] ?? ''
    const framed = await load(browser, src, frame)
    expect(framed).toMatchObject({ status: 200, text: '<p>r2</p>' })
    await release('doc', 3)
    application.answer = confirm()
    expect((await load(browser, css(framed), resource(framed.url))).text).toBe('r2')
    expect(lookups()).toHaveLength(3)
    expect((await load(browser, src, frame)).status).toBe(404)
    expect((await load(browser, '/_forge/guest/doc/', frame)).status).toBe(404)
    expect((await host.request(roomPage, { headers: navigation })).status).toBe(404)
    expect(await outcomes()).toEqual([
      ['manage.room', 'allowed'],
      ['read.room', 'allowed'],
      ['read.open', 'allowed'],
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

  it('counts from the commit, not from the preparation of its batch', async () => {
    const id = await document('doc')
    // The Worker's clock as it was when a slow publication prepared its batch.
    vi.setSystemTime(start - 3_600_000)
    await publish(kept, await editor(), {
      slug: 'doc',
      mode: 'merge',
      expectedRevision: 2,
      files: [{ path: 'style.css', content: 'r3' }],
    })
    const createdAt = await db
      .prepare('SELECT created_at AS at FROM revisions WHERE artefact_id = ? AND number = 3')
      .bind(id)
      .first<number>('at')
    expect(createdAt).toBeGreaterThanOrEqual(start)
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
