import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import {
  Browser,
  formValue,
  type Handle,
  issuer,
  location,
  manage,
  navigation,
  read,
  runtime,
  sessionCookie,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const directNavigation = { ...navigation, 'Sec-Fetch-Site': 'none' }
const sameOriginNavigation = { ...navigation, 'Sec-Fetch-Site': 'same-origin' }
const { DB: db } = env as typeof env & { DB: D1Database }
const publicIndex = { PUBLIC_INDEX: 'true' }

async function seedCatalogue() {
  const now = Date.now()
  await db.batch([
    db
      .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
        VALUES ('fixture-publisher', 'human', 'Fixture publisher', 'publisher', 'active', ?)`)
      .bind(now),
    db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
        VALUES ('field-guide', 'field-guide', 'Public field guide', 'public', 1, 'fixture-publisher', ?, ?),
          ('release-notes', 'release-notes', 'Public release notes', 'public', 1, 'fixture-publisher', ?, ?),
          ('team-notes', 'team-notes', 'Private team notes', 'private', 1, 'fixture-publisher', ?, ?)`)
      .bind(now, now, now, now, now, now),
    db.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, entry_path)
      SELECT id, current_revision, created_by, created_at, 'index.html' FROM artefacts`),
  ])
}

function redirectTo(response: Response, status: number, href: string) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toMatch(/\bno-store\b/)
  const target = location(response)
  expect(target.href).toBe(href)
  return target
}

async function fromReadHome(send: Handle) {
  // The Manage cookie jar must never be used on the read origin (not even for the first hop).
  const response = await send(read, { headers: directNavigation })
  expect(response.headers.getSetCookie()).toEqual([])
  return redirectTo(response, 302, `${manage}/?from=read`)
}

async function publicPage(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('Location')).toBeNull()
  expect(response.headers.get('Content-Type')).toContain('text/html')
  expect(response.headers.getSetCookie()).toEqual([])
  return response.text()
}

it('takes a browser with only a Manage session to the signed-in catalogue', async () => {
  await seedCatalogue()
  const send = runtime(publicIndex)
  const browser = await mockProvider().signedIn(send, 'catalogue-reader')
  expect(browser.cookie(sessionCookie)).toBeTruthy()

  const probe = await fromReadHome(send)
  const manageHome = await browser.request(probe, { headers: directNavigation })
  const catalogue = redirectTo(manageHome, 303, `${manage}/artefacts`)
  const response = await browser.request(catalogue, { headers: directNavigation })
  expect(response.status).toBe(200)
  const html = await response.text()
  expect(html).toContain('catalogue-reader')
  expect(html).toContain('href="/artefacts/team-notes"')
  expect(html).toContain('Private team notes')
})

it('sends an anonymous browser directly to Manage sign-in when PUBLIC_INDEX is false', async () => {
  const send = runtime()
  const idp = mockProvider()
  const probe = await fromReadHome(send)
  const manageHome = await send(probe, { headers: directNavigation })
  expect(manageHome.headers.getSetCookie()).toEqual([])
  const login = redirectTo(manageHome, 302, `${manage}/login?return=%2Fartefacts`)
  const loginPage = await send(login, { headers: directNavigation })
  expect(loginPage.status).toBe(200)
  expect(await loginPage.text()).toContain('<main class="forge-panel forge-panel--sign-in">')
  expect(idp.requests).toBe(0)

  // Direct requests to /?public=1 still serve the landing card without looping.
  const landingHtml = await publicPage(await send(`${read}/?public=1`, { headers: directNavigation }))
  expect(landingHtml).toContain('<main class="forge-panel forge-panel--landing">')
  expect(landingHtml).toContain(`href="${manage}/artefacts">Sign in</a>`)
})

it('clears a revoked Manage cookie and sends the browser to sign-in when PUBLIC_INDEX is false', async () => {
  const send = runtime()
  const idp = mockProvider()
  const browser = await idp.signedIn(send, 'signed-out-private-reader')
  const cookie = browser.cookieHeader()
  expect((await browser.post('/logout', {})).status).toBe(303)
  const upstreamRequests = idp.requests

  const probe = await fromReadHome(send)
  const manageHome = await send(probe, { headers: { ...directNavigation, cookie } })
  expect(manageHome.headers.getSetCookie().join('; ')).toContain(`${sessionCookie}=`)
  redirectTo(manageHome, 302, `${manage}/login?return=%2Fartefacts`)
  expect(idp.requests).toBe(upstreamRequests)
})

it('returns an anonymous browser to the public gallery when PUBLIC_INDEX is true without looping', async () => {
  await seedCatalogue()
  const send = runtime(publicIndex)
  const idp = mockProvider()
  const probe = await fromReadHome(send)
  const manageHome = await send(probe, { headers: directNavigation })
  expect(manageHome.headers.getSetCookie()).toEqual([])
  const fallback = redirectTo(manageHome, 302, `${read}/?public=1`)
  const html = await publicPage(await send(fallback, { headers: directNavigation }))
  expect(html).toContain(`href="${read}/a/field-guide/"`)
  expect(html).toContain('Public field guide')
  expect(html).not.toContain('Private team notes')
  expect(idp.requests).toBe(0)
})

it('returns a browser presenting a revoked Manage cookie to the public gallery', async () => {
  await seedCatalogue()
  const send = runtime(publicIndex)
  const idp = mockProvider()
  const browser = await idp.signedIn(send, 'signed-out-reader')
  const cookie = browser.cookieHeader()
  expect((await browser.post('/logout', {})).status).toBe(303)
  const upstreamRequests = idp.requests

  const probe = await fromReadHome(send)
  const manageHome = await send(probe, { headers: { ...directNavigation, cookie } })
  const fallback = redirectTo(manageHome, 302, `${read}/?public=1`)
  const html = await publicPage(await send(fallback, { headers: directNavigation }))
  expect(html).toContain(`href="${read}/a/field-guide/"`)
  expect(html).toContain('Public field guide')
  expect(html).not.toContain('Private team notes')
  expect(idp.requests).toBe(upstreamRequests)
})

it('still enters silent OIDC revalidation for a stale but live Manage session', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const send = runtime()
  const browser = await mockProvider().signedIn(send, 'stale-reader')
  vi.setSystemTime(start + 11 * 60_000)

  const probe = await fromReadHome(send)
  const response = await browser.request(probe, { headers: directNavigation })
  expect(response.status).toBe(302)
  expect(response.headers.get('Cache-Control')).toMatch(/\bno-store\b/)
  const authorize = location(response)
  expect(authorize.origin).toBe(issuer)
  expect(authorize.searchParams.get('prompt')).toBe('none')
  expect(authorize.searchParams.get('login_hint')).toBe('stale-reader@example.test')
})

it('serves bare HEAD, fetches and prefetches directly and preserves public search', async () => {
  await seedCatalogue()
  const send = runtime(publicIndex)

  const head = await send(read, { method: 'HEAD', headers: directNavigation })
  expect(await publicPage(head)).toBe('')

  const fetchHeaders = { Accept: 'text/html', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }
  const fetchHtml = await publicPage(await send(read, { headers: fetchHeaders }))
  expect(fetchHtml).toContain('Public field guide')
  expect(fetchHtml).toContain('Public release notes')

  const prefetchHeaders = { ...directNavigation, 'Sec-Purpose': 'prefetch' }
  const prefetchHtml = await publicPage(await send(read, { headers: prefetchHeaders }))
  expect(prefetchHtml).toContain('Public field guide')
  expect(prefetchHtml).toContain('Public release notes')

  const search = await send(`${read}/?q=field+guide`, { headers: directNavigation })
  const searchedHtml = await publicPage(search)
  expect(searchedHtml).toContain('Public field guide')
  expect(searchedHtml).not.toContain('Public release notes')
})

it('keeps Clear and view switches on the public gallery during document navigation', async () => {
  await seedCatalogue()
  const send = runtime(publicIndex)
  async function follow(html: string, label: 'Clear' | 'List' | 'Grid') {
    const href = html.match(new RegExp(`<a\\b[^>]*\\bhref="([^"]+)"[^>]*>${label}</a>`))?.[1]
    if (!href) throw new Error(`Missing ${label} link`)
    const target = new URL(href.replaceAll('&amp;', '&'), read)
    expect(target.origin).toBe(read)
    return publicPage(await send(target, { headers: sameOriginNavigation }))
  }

  const search = await send(`${read}/?q=field+guide`, { headers: sameOriginNavigation })
  const searched = await publicPage(search)
  expect(searched).toContain('Public field guide')
  expect(searched).not.toContain('Public release notes')
  const cleared = await follow(searched, 'Clear')
  expect(cleared).toContain('class="forge-gallery"')
  expect(cleared).toContain('Public field guide')
  expect(cleared).toContain('Public release notes')

  const list = await follow(cleared, 'List')
  expect(list).toContain('class="forge-gallery forge-gallery--list"')
  const grid = await follow(list, 'Grid')
  expect(grid).toContain('class="forge-gallery"')
  expect(grid).toContain('Public field guide')
  expect(grid).toContain('Public release notes')
})

it('stays on the public gallery when changing its language', async () => {
  await seedCatalogue()
  const browser = new Browser(runtime(publicIndex))
  const home = `${read}/?public=1`
  const html = await publicPage(await browser.request(home, { headers: sameOriginNavigation }))
  expect(html).toContain('<html lang="en">')
  const changed = await browser.post(
    `${read}/_forge/language`,
    { language: 'fr', return: formValue(html, 'return') },
    read,
  )
  expect(changed.status).toBe(303)
  expect(changed.headers.get('Cache-Control')).toMatch(/\bno-store\b/)
  const href = changed.headers.get('Location')
  if (!href) throw new Error('Missing language return redirect')
  const target = new URL(href, read)
  expect(target.origin).toBe(read)
  const localized = await publicPage(await browser.request(target, { headers: sameOriginNavigation }))
  expect(localized).toContain('<html lang="fr">')
  expect(localized).toContain('Public field guide')
  expect(localized).toContain('Public release notes')
})
