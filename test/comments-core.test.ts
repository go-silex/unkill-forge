import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Member } from '../src/core'
import {
  addComment,
  deleteComment,
  editComment,
  replyComment,
  setCommentStatus,
} from '../src/core/comment-writes'
import { listComments } from '../src/core/comments'
import { setupStorage } from './http'

setupStorage()
const { DB: db } = env as typeof env & { DB: D1Database }
const emailName = ['fallback', 'example.test'].join('@')

const a: Record<string, Member> = Object.fromEntries(
  ['owner', 'reader', 'editor', 'manager', 'external', 'bot', 'pending', 'removed'].map((id) => [
    id,
    { id, kind: 'human', name: id, email: null, role: 'member', affiliation: 'internal', status: 'active' },
  ]),
)

async function fixture() {
  const member =
    db.prepare(`INSERT INTO members (id, kind, name, email, role, affiliation, status, created_at)
    VALUES (?, ?, ?, NULL, ?, ?, ?, 0)`)
  await db.batch([
    member.bind('owner', 'human', emailName, 'admin', 'internal', 'active'),
    member.bind('reader', 'human', 'Reader', 'viewer', 'internal', 'active'),
    member.bind('editor', 'human', 'Editor', 'viewer', 'internal', 'active'),
    member.bind('manager', 'human', 'Manager', 'viewer', 'internal', 'active'),
    member.bind('external', 'human', 'External', 'viewer', 'external', 'active'),
    member.bind('bot', 'bot', 'Bot', 'viewer', 'internal', 'active'),
    member.bind('pending', 'human', 'Pending', 'viewer', 'internal', 'pending'),
    member.bind('removed', 'human', 'Removed', 'viewer', 'internal', 'removed'),
  ])
  const artefact = db.prepare(`INSERT INTO artefacts
    (id, slug, title, visibility, current_revision, created_by, owner_id, internal_access, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 'owner', 'owner', ?, 0, 0)`)
  await db.batch([
    artefact.bind('a', 'one', 'One', 'public', 'reader'),
    artefact.bind('b', 'two', 'Two', 'private', 'none'),
    db.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, entry_path)
      VALUES ('a', 1, 'owner', 0, 'index.html'), ('b', 1, 'owner', 0, 'index.html')`),
    db.prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
      VALUES ('editors', 'editors', 'Editors', 'internal', 'owner', 0),
             ('managers', 'managers', 'Managers', 'internal', 'owner', 0)`),
    db.prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
      VALUES ('editors', 'editor', 'owner', 0), ('managers', 'manager', 'owner', 0)`),
    db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      VALUES ('a', 'editors', 'editor', 'owner', 0), ('a', 'managers', 'manager', 'owner', 0)`),
  ])
}

it('enforces live access, scope and author/editor/manager permissions without leaking hidden IDs', async () => {
  await fixture()
  const internal = await addComment(db, a.owner, { slug: 'one', body: '  internal text  ' })
  const shared = await addComment(db, a.external, { slug: 'one', body: 'shared text' })
  expect(internal).toMatchObject({ scope: 'internal', body: 'internal text', author: { name: 'fallback' } })
  expect(shared).toMatchObject({ scope: 'shared', author: { id: 'external' } })
  expect((await listComments(db, a.external, { slug: 'one' })).threads.map((t) => t.id)).toEqual([shared.id])
  await expect(
    addComment(db, a.external, { slug: 'one', body: 'no', scope: 'internal' }),
  ).rejects.toMatchObject({ code: 'forbidden' })
  for (const id of [internal.id, 'missing']) {
    await expect(replyComment(db, a.external, { slug: 'one', id, body: 'no' })).rejects.toMatchObject({
      code: 'not_found',
    })
  }
  await expect(editComment(db, a.reader, { slug: 'one', id: shared.id, body: 'no' })).rejects.toMatchObject({
    code: 'forbidden',
  })
  await expect(deleteComment(db, a.editor, { slug: 'one', id: shared.id })).rejects.toMatchObject({
    code: 'forbidden',
  })
  await expect(
    setCommentStatus(db, a.reader, { slug: 'one', id: shared.id, status: 'resolved' }),
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(
    await setCommentStatus(db, a.editor, { slug: 'one', id: shared.id, status: 'resolved' }),
  ).toMatchObject({ status: 'resolved', resolvedBy: { id: 'editor' } })
  expect(
    await setCommentStatus(db, a.external, { slug: 'one', id: shared.id, status: 'open' }),
  ).toMatchObject({ status: 'open', resolvedBy: null })
  await db.prepare("DELETE FROM group_members WHERE group_id = 'editors' AND member_id = 'editor'").run()
  await expect(
    setCommentStatus(db, a.editor, { slug: 'one', id: shared.id, status: 'resolved' }),
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(await deleteComment(db, a.manager, { slug: 'one', id: shared.id })).toEqual({})
  await expect(editComment(db, a.external, { slug: 'one', id: shared.id, body: 'no' })).rejects.toMatchObject(
    { code: 'not_found' },
  )
  await expect(replyComment(db, a.owner, { slug: 'two', id: internal.id, body: 'no' })).rejects.toMatchObject(
    { code: 'not_found' },
  )
  for (const actor of ['pending', 'removed']) {
    await expect(listComments(db, a[actor], { slug: 'one' })).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(addComment(db, a[actor], { slug: 'one', body: 'no' })).rejects.toMatchObject({
      code: 'not_found',
    })
  }
  await db
    .prepare("UPDATE artefacts SET visibility = 'private', internal_access = 'none' WHERE id = 'a'")
    .run()
  await expect(listComments(db, a.external, { slug: 'one' })).rejects.toMatchObject({
    code: 'not_found',
  })
  await expect(addComment(db, a.reader, { slug: 'one', body: 'no' })).rejects.toMatchObject({
    code: 'not_found',
  })
})

it('suspends internal threads when a member becomes external and restores them on return', async () => {
  await fixture()
  const root = await addComment(db, a.reader, { slug: 'one', body: 'internal' })
  expect((await listComments(db, a.reader, { slug: 'one' })).threads).toMatchObject([{ id: root.id }])
  await db.prepare("UPDATE members SET affiliation = 'external' WHERE id = 'reader'").run()
  expect((await listComments(db, a.reader, { slug: 'one' })).threads).toEqual([])
  await expect(editComment(db, a.reader, { slug: 'one', id: root.id, body: 'hidden' })).rejects.toMatchObject(
    { code: 'not_found' },
  )
  await db.prepare("UPDATE members SET affiliation = 'internal' WHERE id = 'reader'").run()
  expect((await listComments(db, a.reader, { slug: 'one' })).threads).toMatchObject([
    { id: root.id, body: 'internal' },
  ])
})

it('flattens replies, preserves only useful deleted roots and redacts identities in resolved threads', async () => {
  await fixture()
  const root = await addComment(db, a.bot, { slug: 'one', body: 'root', scope: 'shared' })
  expect(root).toMatchObject({ author: { id: 'bot', kind: 'bot' } })
  const reply = await replyComment(db, a.external, { slug: 'one', id: root.id, body: 'first' })
  const second = await replyComment(db, a.owner, { slug: 'one', id: reply.id, body: 'second' })
  expect(second).toMatchObject({ parentId: root.id, scope: 'shared', target: null })
  await expect(
    setCommentStatus(db, a.owner, { slug: 'one', id: reply.id, status: 'resolved' }),
  ).rejects.toMatchObject({ code: 'invalid_input' })
  await setCommentStatus(db, a.owner, { slug: 'one', id: root.id, status: 'resolved' })
  const listed = await listComments(db, a.external, { slug: 'one' })
  expect(listed.threads[0]).toMatchObject({ resolvedBy: { id: 'owner', name: 'fallback' } })
  expect(listed.threads[0].replies.find(({ id }) => id === second.id)).toMatchObject({
    author: { name: 'fallback' },
  })
  expect(JSON.stringify(listed)).not.toContain(emailName)
  await deleteComment(db, a.bot, { slug: 'one', id: root.id })
  const placeholder = (await listComments(db, a.external, { slug: 'one' })).threads[0]
  expect(placeholder).toMatchObject({
    id: root.id,
    deleted: true,
    scope: 'shared',
    status: 'resolved',
  })
  expect(placeholder.replies.map(({ id }) => id).sort()).toEqual([reply.id, second.id].sort())
  expect(placeholder).not.toHaveProperty('body')
  expect(placeholder).not.toHaveProperty('author')
  await deleteComment(db, a.external, { slug: 'one', id: reply.id })
  await deleteComment(db, a.owner, { slug: 'one', id: second.id })
  expect((await listComments(db, a.external, { slug: 'one' })).threads).toEqual([])
})

it('rejects malformed Unicode and cursors bound to another artefact', async () => {
  await fixture()
  const unpaired = String.fromCharCode(0xd800)
  await expect(addComment(db, a.owner, { slug: 'one', body: unpaired })).rejects.toMatchObject({
    code: 'invalid_input',
  })
  await expect(
    addComment(db, a.owner, {
      slug: 'one',
      body: 'text',
      target: { type: 'quote', exact: unpaired },
    }),
  ).rejects.toMatchObject({ code: 'invalid_input' })
  const root = await addComment(db, a.owner, { slug: 'one', body: 'text' })
  const artefact = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind('one').first<string>('id')
  const seed = db.prepare(`INSERT INTO comments
    (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
    VALUES (?, ?, 1, 'owner', 'internal', '{}', 'seed', 'open', ?)`)
  await db.batch(
    Array.from({ length: 50 }, (_, n) => seed.bind(`cursor-${n}`, artefact, root.createdAt + n + 1)),
  )
  const page = await listComments(db, a.owner, { slug: 'one' })
  if (!page.nextCursor) throw new Error('Expected comment cursor')
  await expect(listComments(db, a.owner, { slug: 'two', cursor: page.nextCursor })).rejects.toMatchObject({
    code: 'invalid_input',
  })
  expect(await listComments(db, a.owner, { slug: 'one', cursor: page.nextCursor })).toMatchObject({
    threads: [{ id: 'cursor-49' }],
  })
  await db.prepare('UPDATE artefacts SET current_revision = 2 WHERE id = ?').bind('a').run()
  expect(await replyComment(db, a.owner, { slug: 'one', id: root.id, body: 'later' })).toMatchObject({
    revision: 2,
  })
})

it('filters stored slide targets and validates trimmed body boundaries', async () => {
  await fixture()
  const slide = await addComment(db, a.owner, {
    slug: 'one',
    body: 'x'.repeat(5000),
    target: { type: 'slide', key: 'intro', index: 2 },
  })
  const quote = await addComment(db, a.owner, {
    slug: 'one',
    body: 'selection',
    target: { type: 'quote', exact: 'selected', slide: { index: 2 }, element: '.content' },
  })
  expect(slide.target).toMatchObject({ slide: { key: 'intro', index: 2 } })
  expect(quote.target).toMatchObject({
    quote: { type: 'TextQuoteSelector', exact: 'selected' },
    element: { type: 'CssSelector', value: '.content' },
  })
  expect(
    (await listComments(db, a.owner, { slug: 'one', slide: 2 })).threads.map((t) => t.id).sort(),
  ).toEqual([slide.id, quote.id].sort())
  for (const body of ['   ', 'x'.repeat(5001)]) {
    await expect(addComment(db, a.owner, { slug: 'one', body })).rejects.toMatchObject({
      code: 'invalid_input',
    })
  }
  await expect(listComments(db, a.owner, { slug: 'one', cursor: 'not-a-cursor' })).rejects.toMatchObject({
    code: 'invalid_input',
  })
})

it('atomically enforces both insertion limits across concurrent writers and counts deleted posts', async () => {
  await fixture()
  const seed = db.prepare(`INSERT INTO comments
    (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at, deleted_at, deleted_by)
    VALUES (?, ?, 1, ?, NULL, 'shared', '{}', ?, 'open', ?, ?, ?)`)
  const now = Date.now()
  await db.batch(
    Array.from({ length: 29 }, (_, n) =>
      seed.bind(
        `rate-${n}`,
        n % 2 ? 'a' : 'b',
        'reader',
        n === 0 ? null : 'seed',
        now,
        n === 0 ? now : null,
        n === 0 ? 'reader' : null,
      ),
    ),
  )
  await db.batch(
    Array.from({ length: 29 }, (_, n) =>
      db
        .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      VALUES (?, ?, 'reader', 'comment.create', ?, ?)`)
        .bind(
          `audit-rate-${n}`,
          now,
          n % 2 ? 'a' : 'b',
          JSON.stringify({ id: `rate-${n}`, parentId: null, scope: 'shared' }),
        ),
    ),
  )
  await db.prepare("UPDATE artefacts SET visibility = 'public' WHERE id = 'b'").run()
  const rate = await Promise.allSettled([
    addComment(db, a.reader, { slug: 'one', body: 'one' }),
    addComment(db, a.reader, { slug: 'two', body: 'two' }),
  ])
  expect(rate.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(rate.filter((r) => r.status === 'rejected')[0]).toMatchObject({ reason: { code: 'rate_limited' } })
  await db.batch([
    db.prepare("UPDATE comments SET created_at = ? WHERE author_id = 'reader'").bind(now - 600001),
    db
      .prepare("UPDATE audit_log SET at = ? WHERE member_id = 'reader' AND action = 'comment.create'")
      .bind(now - 600001),
  ])
  expect(await addComment(db, a.reader, { slug: 'one', body: 'after the window' })).toMatchObject({
    body: 'after the window',
  })
})

it('atomically caps live roots and replies per artefact while deletion frees a slot', async () => {
  await fixture()
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1999)
    INSERT INTO comments (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at)
    SELECT 'seed-' || i, 'a', 1, 'owner', NULL, 'shared', '{}', 'seed', 'open', 0 FROM n`)
    .run()
  const results = await Promise.allSettled([
    addComment(db, a.reader, { slug: 'one', body: 'one' }),
    addComment(db, a.editor, { slug: 'one', body: 'two' }),
  ])
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter((r) => r.status === 'rejected')[0]).toMatchObject({ reason: { code: 'too_large' } })
  await deleteComment(db, a.owner, { slug: 'one', id: 'seed-1' })
  expect(await replyComment(db, a.reader, { slug: 'one', id: 'seed-2', body: 'reply' })).toMatchObject({
    parentId: 'seed-2',
  })
})
