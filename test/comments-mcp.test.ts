import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { botTokenContext, createdBotId, flashNavigation, location, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }
const fallback = ['fallback', 'example.test'].join('@')

it('lets a robot with a token comment as a reader, but not moderate another author’s thread', async () => {
  const { owner: browser, send } = await groupFixture()
  const name = 'Comment robot'
  expect((await browser.post('/admin/bots', { action: 'create', name })).status).toBe(303)
  const id = await createdBotId(name)
  const issued = await browser.post('/admin/bots', {
    action: 'token',
    id,
    name: 'Comment token',
    ...(await botTokenContext(id)),
  })
  expect(issued.status).toBe(303)
  const page = await browser.request(location(issued), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await page.text())?.[1]
  if (!token) throw new Error('Expected robot token')
  const bot = forgeTools(send, token)
  const owner = forgeTools(send, await apiAccess(browser))
  const slug = 'robot-comments'
  await owner('publish', {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: 'document' }],
    audience: { internalAccess: 'reader' },
  })
  const own = await bot('add_comment', { slug, body: 'Observation' })
  expect(own).toMatchObject({ scope: 'internal', author: { id, kind: 'bot', name } })
  const other = await owner('add_comment', { slug, body: 'Follow-up' })
  expect(await bot('set_comment_status', { slug, id: other.id, status: 'resolved' })).toMatchObject({
    error: 'forbidden',
  })
  expect(await bot('set_comment_status', { slug, id: own.id, status: 'resolved' })).toMatchObject({
    resolvedBy: { id, kind: 'bot', name },
  })
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 29)
    INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT 'seed-' || i, at, member_id, action, artefact_id, detail_json
    FROM n CROSS JOIN audit_log WHERE action = 'comment.create' AND member_id = ?`)
    .bind(id)
    .run()
  expect(await bot('reply_comment', { slug, id: other.id, body: 'No slot' })).toMatchObject({
    error: 'rate_limited',
  })
})

it('uses OAuth membership and current audience for private and public comments', async () => {
  const fixture = await groupFixture()
  const guest = await addMember(fixture, 'comment-guest')
  const group = await createGroup(fixture.owner, 'comment-partners', 'Partners')
  await groupChange(fixture.owner, group, 'add-member', { memberId: guest.id })
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const external = forgeTools(fixture.send, await oauthAccess(fixture.send, guest.browser))
  const slug = 'comment-private'
  expect(
    await owner('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: 'first' }],
      expectedRevision: 0,
      audience: { internalAccess: 'none', groups: [{ group: 'comment-partners', access: 'reader' }] },
    }),
  ).toMatchObject({ revision: 1 })
  const identity = await owner('whoami')
  await db.prepare('UPDATE members SET name = ? WHERE id = ?').bind(fallback, identity.member.id).run()
  const privateRoot = await owner('add_comment', { slug, body: 'private' })
  const sharedRoot = await owner('add_comment', {
    slug,
    body: 'shared',
    scope: 'shared',
    target: { type: 'slide', key: 'intro', index: 1 },
  })
  expect(privateRoot).toMatchObject({
    scope: 'internal',
    revision: 1,
    body: 'private',
    author: { name: 'fallback' },
    target: {},
  })
  expect(sharedRoot).toMatchObject({ scope: 'shared', target: { slide: { key: 'intro', index: 1 } } })
  expect(await external('list_comments', { slug })).toMatchObject({ threads: [{ id: sharedRoot.id }] })
  expect(await external('add_comment', { slug, body: 'no', scope: 'internal' })).toMatchObject({
    error: 'forbidden',
  })
  expect(await external('reply_comment', { slug, id: privateRoot.id, body: 'no' })).toMatchObject({
    error: 'not_found',
  })
  const reply = await external('reply_comment', { slug, id: sharedRoot.id, body: 'reply' })
  expect(reply).toMatchObject({ parentId: sharedRoot.id, scope: 'shared', body: 'reply', target: null })
  expect(await external('edit_comment', { slug, id: reply.id, body: ' revised ' })).toMatchObject({
    body: 'revised',
  })
  expect(await external('set_comment_status', { slug, id: sharedRoot.id, status: 'resolved' })).toMatchObject(
    { error: 'forbidden' },
  )
  expect(await owner('set_comment_status', { slug, id: sharedRoot.id, status: 'resolved' })).toMatchObject({
    resolvedBy: { name: 'fallback' },
  })
  expect(
    await owner('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: 'second' }],
      expectedRevision: 1,
    }),
  ).toMatchObject({ revision: 2 })
  expect(await external('list_comments', { slug, slide: 'intro', status: 'resolved' })).toMatchObject({
    threads: [
      { id: sharedRoot.id, revision: 1, resolvedBy: { name: 'fallback' }, replies: [{ id: reply.id }] },
    ],
  })
  expect(await owner('set_audience', { slug, groups: [] })).toMatchObject({ groups: [] })
  expect(await external('list_comments', { slug })).toMatchObject({ error: 'not_found' })
  expect(await external('reply_comment', { slug, id: sharedRoot.id, body: 'no' })).toMatchObject({
    error: 'not_found',
  })
  expect(await owner('set_visibility', { slug, visibility: 'public' })).toMatchObject({
    visibility: 'public',
  })
  expect(await external('list_comments', { slug })).toMatchObject({ threads: [{ id: sharedRoot.id }] })
  await groupChange(fixture.owner, group, 'remove-member', { memberId: guest.id })
  expect(await external('list_comments', { slug })).toMatchObject({ threads: [{ id: sharedRoot.id }] })
})

it('paginates visible roots with filter-bound cursors and hides deleted empty threads', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const slug = 'comment-pages'
  expect(
    await owner('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: 'slides' }],
      expectedRevision: 0,
    }),
  ).toMatchObject({ revision: 1 })
  const actor = (await owner('whoami')).member.id
  const artefact = await db
    .prepare('SELECT id FROM artefacts WHERE slug = ?')
    .bind(slug)
    .first<{ id: string }>()
  if (!artefact) throw new Error('Expected artefact')
  const insert =
    db.prepare(`INSERT INTO comments (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at)
    VALUES (?, ?, 1, ?, NULL, 'internal', ?, 'body', 'open', ?)`)
  await db.batch(
    Array.from({ length: 51 }, (_, n) =>
      insert.bind(
        `page-${String(n).padStart(2, '0')}`,
        artefact.id,
        actor,
        JSON.stringify({ slide: { key: 'intro', index: 3 } }),
        n,
      ),
    ),
  )
  const first = await owner('list_comments', { slug, slide: 'intro', status: 'open' })
  expect(first.threads.map((thread: { id: string }) => thread.id)).toEqual(
    Array.from({ length: 50 }, (_, n) => `page-${String(n).padStart(2, '0')}`),
  )
  expect(first.nextCursor).toEqual(expect.any(String))
  const second = await owner('list_comments', {
    slug,
    slide: 'intro',
    status: 'open',
    cursor: first.nextCursor,
  })
  expect(second.threads.map((thread: { id: string }) => thread.id)).toEqual(['page-50'])
  expect(second).not.toHaveProperty('nextCursor')
  expect(
    await owner('list_comments', { slug, slide: 3, status: 'open', cursor: first.nextCursor }),
  ).toMatchObject({ error: 'invalid_input' })
  expect(await owner('list_comments', { slug, cursor: 'not-a-cursor' })).toMatchObject({
    error: 'invalid_input',
  })
  expect(await owner('delete_comment', { slug, id: 'page-50' })).toEqual({})
  expect((await owner('list_comments', { slug, slide: 3 })).threads).toHaveLength(50)
})

it('rejects malformed or oversized target shapes and slide filters at the MCP boundary', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const slug = 'comment-targets'
  await owner('publish', {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: 'document' }],
    expectedRevision: 0,
  })
  for (const target of [
    { type: 'slide', index: 0 },
    { type: 'slide', index: 10001 },
    { type: 'slide', key: '' },
    { type: 'slide' },
    { type: 'slide', key: 'valid', path: '../hidden' },
    { type: 'quote', exact: '' },
    { type: 'quote', exact: 'x'.repeat(1001) },
    { type: 'quote', exact: 'x', prefix: 'p'.repeat(65) },
    { type: 'quote', exact: 'x', element: 'x'.repeat(1001) },
    { type: 'quote', exact: '🚀'.repeat(1000), prefix: '🚀'.repeat(64), suffix: '🚀'.repeat(64) },
    { type: 'point', x: 50, y: 50 },
  ]) {
    expect(await owner('add_comment', { slug, body: 'text', target })).toMatchObject({
      error: 'invalid_input',
    })
  }
  for (const slide of [0, 10001, '']) {
    expect(await owner('list_comments', { slug, slide })).toMatchObject({ error: 'invalid_input' })
  }
})

it('audits metadata without comment text across create, edit, resolve and delete', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const slug = 'comment-audit'
  await owner('publish', {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: 'document' }],
    expectedRevision: 0,
  })
  const secretBody = 'SYNTHETIC_COMMENT_TEXT_NOT_FOR_AUDIT'
  const root = await owner('add_comment', { slug, body: secretBody, scope: 'shared' })
  const reply = await owner('reply_comment', { slug, id: root.id, body: secretBody })
  await owner('edit_comment', { slug, id: reply.id, body: `${secretBody}_EDITED` })
  await owner('set_comment_status', { slug, id: root.id, status: 'resolved' })
  await owner('delete_comment', { slug, id: reply.id })
  const { results } = await db
    .prepare("SELECT action, detail_json FROM audit_log WHERE action LIKE 'comment.%' ORDER BY rowid")
    .all<{ action: string; detail_json: string }>()
  expect(results.map((row) => row.action)).toEqual([
    'comment.create',
    'comment.create',
    'comment.edit',
    'comment.status',
    'comment.delete',
  ])
  expect(JSON.parse(results[0].detail_json)).toEqual({ id: root.id, parentId: null, scope: 'shared' })
  expect(JSON.parse(results[1].detail_json)).toEqual({ id: reply.id, parentId: root.id, scope: 'shared' })
  expect(JSON.parse(results[3].detail_json)).toMatchObject({ id: root.id, status: 'resolved' })
  expect(JSON.stringify(results)).not.toContain(secretBody)
})
