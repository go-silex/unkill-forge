import { env } from 'cloudflare:test'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import inlineScripts from '../src/reading-room/generated/inline-scripts.json'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, identity } from './groups-helpers'
import {
  Browser,
  botTokenContext,
  createdBotId,
  flashNavigation,
  location,
  manage,
  navigation,
  read,
  setupStorage,
} from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }
const sameOrigin = { 'Sec-Fetch-Site': 'same-origin' }
const json = { ...sameOrigin, origin: manage, 'content-type': 'application/json' }

function room(browser: Browser, slug: string) {
  const path = `/view/${slug}/comments`
  const reply = async (response: Response) => ({ status: response.status, text: await response.text() })
  return {
    path,
    async get(query = '') {
      const { status, text } = await reply(await browser.request(`${path}${query}`, { headers: sameOrigin }))
      return { status, text, body: JSON.parse(text) }
    },
    async post(input: object, headers: Record<string, string> = json) {
      const response = await browser.request(path, { method: 'POST', headers, body: JSON.stringify(input) })
      const { status, text } = await reply(response)
      return { status, text, body: JSON.parse(text) }
    },
  }
}

async function botTools(owner: Browser, send: Parameters<typeof forgeTools>[0], name: string) {
  expect((await owner.post('/admin/bots', { action: 'create', name })).status).toBe(303)
  const id = await createdBotId(name)
  const issued = await owner.post('/admin/bots', {
    action: 'token',
    id,
    name: 'Room token',
    ...(await botTokenContext(id)),
  })
  const notice = await owner.request(location(issued), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await notice.text())?.[1]
  if (!token) throw new Error('Expected robot token')
  return { id, tools: forgeTools(send, token) }
}

it('applies the MCP comment rules to internal, external and bot members and never shows emails', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const guest = await addMember(fixture, 'room-guest')
  const colleague = await addMember(fixture, 'room-colleague', 'internal')
  const group = await createGroup(fixture.owner, 'room-partners', 'Partners')
  await groupChange(fixture.owner, group, 'add-member', { memberId: guest.id })
  const slug = 'room-rules'
  await owner('publish', {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: '<section data-forge-slide="intro">Intro</section>' }],
    audience: { internalAccess: 'reader', groups: [{ group: 'room-partners', access: 'reader' }] },
  })
  const bot = await botTools(fixture.owner, fixture.send, 'Room robot')
  const manager = room(fixture.owner, slug)
  const external = room(guest.browser, slug)
  const internal = room(colleague.browser, slug)

  const privateRoot = await manager.post({ action: 'add', body: 'Internal only' })
  expect(privateRoot).toMatchObject({ status: 200, body: { scope: 'internal', target: {}, status: 'open' } })
  const sharedRoot = await manager.post({
    action: 'add',
    body: 'For everyone',
    scope: 'shared',
    target: { type: 'slide', key: 'intro', index: 1, path: 'index.html' },
  })
  expect(sharedRoot.body).toMatchObject({
    scope: 'shared',
    target: { path: 'index.html', slide: { key: 'intro' } },
  })
  const botRoot = await bot.tools('add_comment', { slug, body: 'Robot note', scope: 'shared' })

  const seen = await external.get()
  expect(seen.status).toBe(200)
  expect(seen.body.threads.map(({ id }: { id: string }) => id)).toEqual([sharedRoot.body.id, botRoot.id])
  expect(seen.body.threads[1].author).toEqual({ id: bot.id, name: 'Room robot', kind: 'bot' })
  expect(seen.body.viewer).toEqual({ id: guest.id, affiliation: 'external', access: 'reader' })
  expect(await external.post({ action: 'add', body: 'Secret', scope: 'internal' })).toMatchObject({
    status: 403,
    body: { error: 'forbidden' },
  })
  const guestRoot = await external.post({ action: 'add', body: 'Question' })
  expect(guestRoot.body).toMatchObject({ scope: 'shared', author: { id: guest.id, name: 'room-guest' } })
  expect((await external.post({ action: 'reply', id: privateRoot.body.id, body: 'x' })).status).toBe(404)
  for (const action of [
    { action: 'status', id: sharedRoot.body.id, status: 'resolved' },
    { action: 'edit', id: sharedRoot.body.id, body: 'Changed' },
    { action: 'delete', id: botRoot.id },
  ]) {
    expect(await external.post(action)).toMatchObject({ status: 403, body: { error: 'forbidden' } })
  }
  const answer = await external.post({ action: 'reply', id: sharedRoot.body.id, body: 'Answer' })
  expect(answer.body).toMatchObject({ parentId: sharedRoot.body.id, scope: 'shared', target: null })
  expect(await external.post({ action: 'edit', id: answer.body.id, body: ' Better ' })).toMatchObject({
    status: 200,
    body: { body: 'Better', editedAt: expect.any(Number) },
  })
  expect(await external.post({ action: 'status', id: guestRoot.body.id, status: 'resolved' })).toMatchObject({
    status: 200,
    body: { status: 'resolved', resolvedBy: { id: guest.id, name: 'room-guest' } },
  })

  const colleagueView = await internal.get()
  expect(colleagueView.body.viewer).toEqual({ id: colleague.id, affiliation: 'internal', access: 'reader' })
  expect(colleagueView.body.threads).toHaveLength(4)
  expect(await internal.post({ action: 'status', id: botRoot.id, status: 'resolved' })).toMatchObject({
    status: 403,
  })
  expect((await internal.post({ action: 'delete', id: answer.body.id })).status).toBe(403)
  expect(await internal.post({ action: 'add', body: 'Team note' })).toMatchObject({
    body: { scope: 'internal' },
  })
  expect(await manager.post({ action: 'status', id: botRoot.id, status: 'resolved' })).toMatchObject({
    body: { resolvedBy: { name: 'owner', kind: 'human' } },
  })
  expect(await manager.post({ action: 'delete', id: answer.body.id })).toEqual({
    status: 200,
    text: '{}',
    body: {},
  })
  expect(await bot.tools('list_comments', { slug, status: 'resolved' })).toMatchObject({
    threads: [{ id: botRoot.id }, { id: guestRoot.body.id }],
  })

  const everything = [
    await manager.get(),
    await external.get(),
    await internal.get(),
    await manager.get('?status=resolved'),
  ]
  for (const { text } of everything) expect(text).not.toContain('@')
  expect(everything[0].body.viewer).toMatchObject({ affiliation: 'internal', access: 'manager' })
})

it('keeps page selection threads identical in the room and MCP, scoped, and off anonymous share links', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const guest = await addMember(fixture, 'page-guest')
  const group = await createGroup(fixture.owner, 'page-partners', 'Partners')
  await groupChange(fixture.owner, group, 'add-member', { memberId: guest.id })
  const slug = 'page-quotes'
  await owner('publish', {
    slug,
    mode: 'replace',
    files: [
      {
        path: 'index.html',
        content: '<section id="south"><h2>South</h2><p>The south crossing stays on schedule.</p></section>',
      },
    ],
    audience: { internalAccess: 'reader', groups: [{ group: 'page-partners', access: 'reader' }] },
  })
  const manager = room(fixture.owner, slug)
  const external = room(guest.browser, slug)
  const target = {
    type: 'quote',
    exact: 'stays on schedule',
    prefix: 'SouthThe south crossing ',
    suffix: '.',
    path: 'index.html',
    element: '#south > p:nth-of-type(1)',
  }
  const internalRoot = await manager.post({
    action: 'add',
    body: 'Internal page note',
    scope: 'internal',
    target,
  })
  const sharedRoot = await manager.post({ action: 'add', body: 'Shared page note', scope: 'shared', target })
  for (const root of [internalRoot, sharedRoot])
    expect(root).toMatchObject({
      status: 200,
      body: {
        target: {
          path: 'index.html',
          element: { type: 'CssSelector', value: '#south > p:nth-of-type(1)' },
          quote: {
            type: 'TextQuoteSelector',
            exact: 'stays on schedule',
            prefix: 'SouthThe south crossing ',
            suffix: '.',
          },
        },
      },
    })
  expect(sharedRoot.body.target).not.toHaveProperty('slide')
  const listed = await owner('list_comments', { slug })
  expect(listed.threads.map(({ body, target }: { body: string; target: unknown }) => [body, target])).toEqual(
    [
      ['Internal page note', internalRoot.body.target],
      ['Shared page note', sharedRoot.body.target],
    ],
  )
  expect((await external.get()).body.threads.map(({ body }: { body: string }) => body)).toEqual([
    'Shared page note',
  ])

  const share = await owner('create_share_link', { slug })
  if (!share?.url) throw new Error('Expected a share URL')
  const anonymous = new Browser(fixture.send)
  const shared = await anonymous.request(share.url, { headers: navigation })
  expect(shared.status).toBe(200)
  const html = await shared.text()
  expect(html).toContain('stays on schedule')
  expect(html).not.toContain('page note')
  expect((await anonymous.request(`${share.url}_forge/guest/${slug}/`, { headers: navigation })).status).toBe(
    404,
  )
  const roomRead = await anonymous.request(`${manage}${manager.path}`, { headers: sameOrigin })
  expect(roomRead.status).not.toBe(200)
  expect(await roomRead.text()).not.toContain('page note')
})

it('reports removed documents only for visible threads on the requested page', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const guest = await addMember(fixture, 'room-reviewer')
  const group = await createGroup(fixture.owner, 'reviewers', 'Reviewers')
  await groupChange(fixture.owner, group, 'add-member', { memberId: guest.id })
  const slug = 'room-paths'
  const files = ['index.html', 'appendix.html', 'draft.html'].map((path) => ({ path, content: path }))
  await owner('publish', {
    slug,
    mode: 'replace',
    files,
    audience: { groups: [{ group: 'reviewers', access: 'reader' }] },
  })
  const manager = room(fixture.owner, slug)
  const external = room(guest.browser, slug)
  for (const { path } of files) {
    const result = await manager.post({
      action: 'add',
      body: path,
      scope: path === 'draft.html' ? 'internal' : 'shared',
      target: { type: 'slide', key: path === 'index.html' ? 'intro' : 'extra', index: 1, path },
    })
    expect(result.status).toBe(200)
  }
  expect((await external.get()).body.missingPaths).toEqual([])
  await owner('publish', { slug, mode: 'replace', files: [files[0]], expectedRevision: 1 })
  expect((await manager.get()).body.missingPaths.sort()).toEqual(['appendix.html', 'draft.html'])
  const visible = (await external.get()).body
  expect(visible.missingPaths).toEqual(['appendix.html'])
  expect(visible.threads.map(({ body }: { body: string }) => body).sort()).toEqual([
    'appendix.html',
    'index.html',
  ])
  expect((await external.get('?slide=intro')).body).toMatchObject({
    threads: [{ target: { path: 'index.html' } }],
    missingPaths: [],
  })
})

it('keeps the room endpoint same-origin, typed, bounded and limited to readers', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const slug = 'room-endpoint'
  const files = [
    { path: 'index.html', content: '<section data-forge-slide="intro">Intro</section>' },
    { path: 'appendix.html', content: '<p>Appendix</p>' },
  ]
  await owner('publish', { slug, mode: 'replace', files, audience: { internalAccess: 'reader' } })
  const manager = room(fixture.owner, slug)
  // The panel's conversion of a guest selection (scripts/comments-panel.test.ts) stores the guest's own form.
  const selection = {
    type: 'quote',
    exact: 'Appendix',
    prefix: 'See ',
    suffix: ' here',
    path: 'appendix.html',
    slide: { key: 'kept', index: 3 },
    element: '#kept > p:nth-of-type(1)',
  }
  const appendix = await manager.post({ action: 'add', body: 'On the appendix', target: selection })
  expect(appendix.body.target).toEqual({
    path: 'appendix.html',
    slide: { key: 'kept', index: 3 },
    element: { type: 'CssSelector', value: '#kept > p:nth-of-type(1)' },
    quote: { type: 'TextQuoteSelector', exact: 'Appendix', prefix: 'See ', suffix: ' here' },
  })
  const slide = await manager.post({
    action: 'add',
    body: 'Intro',
    target: { type: 'slide', key: 'intro', index: 2 },
  })
  expect((await manager.get()).body.missingPaths).toEqual([])
  expect((await manager.get('?slide=2')).body.threads).toMatchObject([{ id: slide.body.id }])
  expect((await manager.get('?slide=002')).body.threads).toMatchObject([{ id: slide.body.id }])
  expect((await manager.get('?slide=intro&status=open')).body.threads).toMatchObject([{ id: slide.body.id }])
  await owner('publish', { slug, mode: 'replace', files: [files[0]], expectedRevision: 1 })
  expect((await manager.get()).body).toMatchObject({
    threads: [{ id: appendix.body.id }, { id: slide.body.id }],
    missingPaths: ['appendix.html'],
  })

  for (const query of ['?status=open&status=open', '?slug=other', '?page=2', '?status=closed', '?slide=0']) {
    expect(await manager.get(query)).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
  }
  const crossSite = await fixture.owner.request(manager.path, { headers: { 'Sec-Fetch-Site': 'same-site' } })
  expect([crossSite.status, await crossSite.json()]).toEqual([403, { error: 'forbidden' }])
  const head = await fixture.owner.request(manager.path, { method: 'HEAD', headers: sameOrigin })
  expect(head.status).toBe(200)
  const add = { action: 'add', body: 'Hello' }
  expect((await fixture.owner.request(manager.path, { method: 'POST', body: '{}' })).status).toBe(403)
  const fromRead = await fixture.owner.request(manager.path, {
    method: 'POST',
    headers: { ...json, origin: read },
    body: JSON.stringify(add),
  })
  expect(fromRead.status).toBe(403)
  expect(await manager.post(add, { ...json, 'content-type': 'text/plain' })).toMatchObject({ status: 400 })
  expect(await manager.post({ ...add, body: 'x'.repeat(33 * 1024) })).toMatchObject({
    status: 413,
    body: { error: 'too_large' },
  })
  for (const input of [{ ...add, slug }, { action: 'move', id: slide.body.id }, { action: 'delete' }]) {
    expect(await manager.post(input)).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
  }
  const malformed = await fixture.owner.request(manager.path, {
    method: 'POST',
    headers: json,
    body: '{"action":',
  })
  expect([malformed.status, await malformed.json()]).toEqual([400, { error: 'invalid_input' }])
  expect((await manager.post({ action: 'status', id: crypto.randomUUID(), status: 'open' })).status).toBe(404)

  const outsider = await addMember(fixture, 'room-outsider')
  expect(await room(outsider.browser, slug).get()).toMatchObject({
    status: 404,
    body: { error: 'not_found' },
  })
  expect((await room(outsider.browser, slug).post(add)).status).toBe(404)
  const pending = await fixture.idp.signedIn(fixture.send, 'room-pending', identity('room-pending'))
  expect(await room(pending, slug).get()).toMatchObject({ status: 404, body: { error: 'not_found' } })
  const anonymous = await fixture.send(manager.path, { headers: sameOrigin })
  expect(anonymous.status).toBe(302)
  expect(location(anonymous).pathname).toBe('/login')
  expect((await fixture.owner.request(`/view/${slug}/comments/`, { headers: sameOrigin })).status).toBe(404)

  const memberId = (await owner('whoami')).member.id
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
    INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT 'seed-' || i, CAST(unixepoch('subsec') * 1000 AS INTEGER), ?1, 'comment.create', NULL, '{}' FROM n`)
    .bind(memberId)
    .run()
  expect(await manager.post(add)).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
})

it('serves the panel in the reading room with a script the room policy allows by hash', async () => {
  const fixture = await groupFixture()
  const slug = 'room-panel'
  await forgeTools(fixture.send, await apiAccess(fixture.owner))('publish', {
    slug,
    title: 'Quarterly review',
    mode: 'replace',
    files: [{ path: 'index.html', content: '<p>Deck</p>' }],
    audience: { internalAccess: 'reader' },
  })
  const room = await fixture.owner.request(`/view/${slug}?_forge_room=1`, { headers: navigation })
  expect(room.status).toBe(200)
  const html = await room.text()
  expect(html).toContain('<h1 class="forge-title"><span><span>Quarterly review</span></span></h1>')
  expect(html).toContain('href="/artefacts">Back to artefacts</a>')
  expect(html).toContain(`href="/artefacts/${slug}">Details</a>`)
  expect(html).toContain('id="forge-comments" open=""')
  const policy = room.headers.get('Content-Security-Policy') ?? ''
  const scripts = html
    .split('<script>')
    .slice(1)
    .map((part) => part.slice(0, part.indexOf('</script>')))
  const panel = scripts.filter((script) => script.includes('forge-comments-panel'))
  expect(panel).toHaveLength(1)
  expect(`'sha256-${createHash('sha256').update(panel[0]).digest('base64')}'`).toBe(inlineScripts.panel.hash)
  for (const script of scripts) {
    expect(policy).toContain(`'sha256-${createHash('sha256').update(script).digest('base64')}'`)
  }
  expect(policy).toContain(inlineScripts.panel.hash)
  const presenter = await fixture.owner.request(`/view/${slug}?mode=presenter&_forge_room=1`, {
    headers: navigation,
  })
  expect(presenter.status).toBe(200)
  expect(presenter.headers.get('Content-Security-Policy')).not.toContain(inlineScripts.panel.hash)
  const labels = /data-labels="([^"]+)"/.exec(html)?.[1]?.replaceAll('&quot;', '"')
  expect(JSON.parse(labels ?? '')).toMatchObject({
    slide: 'Slide {n}',
    errors: { session: expect.any(String) },
  })
})
