import { expect, it } from 'vitest'
import { renderNotes } from '../src/manage/ui/notes-markdown'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, type Browser, type Handle, listedId, navigation, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const slug = 'talk'
const files = [{ path: 'index.html', content: '<section data-forge-slide="intro"><h1>Talk</h1></section>' }]
const notes = {
  global: 'Opening **reminder** <script>alert(1)</script> [docs](https://example.test/a?b=1&c=2)',
  slides: [{ key: 'intro', body: '- First point\n- [unsafe](javascript:alert(1))' }],
}
const sameOrigin = { 'Sec-Fetch-Site': 'same-origin' }

async function fixture() {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const guest = await idp.signedIn(send, 'external')
  const guestId = await listedId(owner, '/admin/members', 'external@example.test')
  expect(
    (await owner.post('/admin/members', { action: 'affiliation', id: guestId, affiliation: 'external' }))
      .status,
  ).toBe(303)
  const call = forgeTools(send, await apiAccess(owner))
  expect(await call('publish', { slug, mode: 'replace', files, notes })).toMatchObject({ revision: 1 })
  expect(await call('set_visibility', { slug, visibility: 'public' })).toMatchObject({ visibility: 'public' })
  return { send, owner, guest, call }
}

// Forge renders its inline scripts as bare `<script>` elements.
const scriptBodies = (html: string) =>
  html
    .split('<script>')
    .slice(1)
    .map((part) => part.slice(0, part.indexOf('</script>')))

async function hashedScripts(response: Response) {
  const policy = response.headers.get('Content-Security-Policy') ?? ''
  const html = await response.text()
  const scripts = scriptBodies(html)
  expect(scripts.length).toBeGreaterThan(0)
  for (const script of scripts) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)))
    expect(policy).toContain(`'sha256-${btoa(String.fromCharCode(...digest))}'`)
  }
  return { html, policy, scripts }
}

const view = (browser: Browser, mode: string) =>
  browser.request(`/view/${slug}?mode=${mode}&_forge_room=1`, { headers: navigation })
const notesOf = (
  browser: Browser | Handle,
  revision: string,
  headers: Record<string, string> = sameOrigin,
) => {
  const path = `/view/${slug}/notes?revision=${revision}`
  return typeof browser === 'function' ? browser(path, { headers }) : browser.request(path, { headers })
}

it('opens a console and an audience window whose markup and scripts never carry notes', async () => {
  const { owner, guest } = await fixture()
  const room = await view(owner, 'review')
  expect(room.status).toBe(200)
  const roomPage = await hashedScripts(room)
  expect(roomPage.html).toContain(`href="/view/${slug}?mode=presenter"`)
  expect(roomPage.html).toContain(
    `<div id="forge-comments"><div class="forge-comments" id="forge-comments-panel" data-endpoint="/view/${slug}/comments"`,
  )

  const bootstrap = await owner.request(`/view/${slug}?mode=presenter`, { headers: navigation })
  expect(bootstrap.headers.get('Location')).toBe(`${read}/_forge/room-session/${slug}/?mode=presenter`)

  const consolePage = await view(owner, 'presenter')
  expect(consolePage.status).toBe(200)
  const presenter = await hashedScripts(consolePage)
  expect(presenter.policy).toContain(`frame-src ${read}`)
  expect(presenter.html).toContain(`data-notes="/view/${slug}/notes"`)
  expect(presenter.html).toContain(`data-audience="/view/${slug}?mode=audience&amp;_forge_room=1"`)
  expect(presenter.html).toContain(`src="${read}/_forge/guest/${slug}/?presenting=1"`)
  expect(presenter.html).toContain(`src="${read}/_forge/guest/${slug}/?presenting=preview"`)
  expect(presenter.html).toContain('Preview unavailable for this deck.')
  expect(presenter.html).toContain('id="forge-presenter-slide-notes"')

  const audience = await view(owner, 'audience')
  expect(audience.status).toBe(200)
  const window = await hashedScripts(audience)
  expect(window.html).toContain(`src="${read}/_forge/guest/${slug}/?presenting=1"`)
  for (const leak of ['/notes', 'forge-presenter-slide-notes', 'data-notes'])
    expect(window.html).not.toContain(leak)
  for (const script of [presenter, roomPage])
    for (const body of script.scripts) expect(window.html).not.toContain(body)

  for (const page of [roomPage, presenter, window]) {
    expect(page.html).not.toContain('reminder')
    expect(page.html).not.toContain('First point')
  }

  const external = await hashedScripts(await view(guest, 'presenter'))
  expect(external.html).toContain('id="forge-presenter"')
  expect(external.html).not.toContain('data-notes')
  expect(external.html).not.toContain('forge-presenter-slide-notes')
})

it('serves sanitized notes of the requested revision to internal readers only', async () => {
  const { send, owner, guest, call } = await fixture()
  const replacement = { global: 'Second take', slides: [{ key: 'intro', body: '## Updated' }] }
  expect(await call('edit_notes', { slug, notes: replacement, expectedRevision: 1 })).toEqual({ revision: 2 })
  expect(await call('edit_notes', { slug, notes: null, expectedRevision: 2 })).toEqual({ revision: 3 })

  const first = await notesOf(owner, '1')
  expect(first.status).toBe(200)
  expect(first.headers.get('Cache-Control')).toContain('no-store')
  expect(await first.json()).toEqual({
    revision: 1,
    global:
      '<p>Opening <strong>reminder</strong> &lt;script&gt;alert(1)&lt;/script&gt; <a href="https://example.test/a?b=1&amp;c=2" rel="noopener noreferrer" target="_blank">docs</a></p>',
    slides: [{ key: 'intro', html: '<ul><li>First point</li><li>[unsafe](javascript:alert(1))</li></ul>' }],
  })
  expect(await (await notesOf(owner, '2')).json()).toEqual({
    revision: 2,
    global: '<p>Second take</p>',
    slides: [{ key: 'intro', html: '<h4>Updated</h4>' }],
  })
  expect(await (await notesOf(owner, '3')).json()).toEqual({ revision: 3, global: '', slides: [] })

  expect((await notesOf(owner, '4')).status).toBe(404)
  for (const revision of ['0', '01', '-1', 'x', '', '1234567890'])
    expect((await notesOf(owner, revision)).status).toBe(400)
  expect((await notesOf(owner, '1', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
  expect((await notesOf(owner, '1', { 'Sec-Fetch-Site': 'same-site' })).status).toBe(403)
  expect((await notesOf(owner, '1', {})).status).toBe(200)
  const external = await notesOf(guest, '1')
  expect(external.status).toBe(404)
  expect(await external.text()).not.toContain('reminder')
  const anonymous = await notesOf(send, '1')
  expect(anonymous.status).toBe(302)
  expect(await anonymous.text()).not.toContain('reminder')
  expect((await owner.request('/view/missing/notes?revision=1', { headers: sameOrigin })).status).toBe(404)
})

it('renders notes Markdown without raw HTML or unsafe links', async () => {
  expect(
    await renderNotes(
      '# Title\n\n1. *one* `<b>`\n2. two\n\n> quoted\n\n```\n<img src=x onerror=alert(1)>\n```\n\n[x](data:text/html,1) [y](mailto:a@example.test) <a href="https://example.test">raw</a>',
    ),
  ).toBe(
    '<h3>Title</h3><ol><li><em>one</em> <code>&lt;b&gt;</code></li><li>two</li></ol><blockquote><p>quoted</p></blockquote><pre><code>&lt;img src=x onerror=alert(1)&gt;</code></pre><p>[x](data:text/html,1) <a href="mailto:a@example.test" rel="noopener noreferrer" target="_blank">y</a> &lt;a href=&quot;https://example.test&quot;&gt;raw&lt;/a&gt;</p>',
  )
  expect(await renderNotes('[a" onclick="x](https://example.test/"onmouseover="x)')).not.toMatch(/ on\w+="/)
})
