import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { purgeArtefact, resumeArtefactPurge } from '../src/core/purge'
import { configuredEnv } from './http'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

const artefact = db.prepare(`INSERT INTO artefacts
  (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
  VALUES (?1, ?1, 'Example', 'private', 0, 'member', 1, 1, 'member')`)
const revision = db.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
  VALUES (?, 1, 'member', 1, 'Example')`)
const comment = db.prepare(`INSERT INTO comments
  (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at)
  VALUES (?1, ?2, 1, 'member', ?3, ?4, ?5, ?6, ?7, 1)`)

beforeEach(async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0021_comments.sql'),
  )
  await db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
    VALUES ('member', 'human', 'Member', 'admin', 'active', 1)`)
    .run()
})

it('preserves previous Worker writes and permits its hard purge after migration', async () => {
  await db.batch([artefact.bind('before'), revision.bind('before')])
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    artefact.bind('after'),
    revision.bind('after'),
    comment.bind('root', 'before', null, 'shared', '{}', 'Root', 'open'),
    comment.bind('reply', 'before', 'root', 'shared', null, 'Reply', null),
  ])
  await db.prepare("DELETE FROM revisions WHERE artefact_id = 'before'").run()
  expect(await db.prepare("SELECT revision FROM comments WHERE id = 'root'").first('revision')).toBe(1)
  await db.prepare("DELETE FROM artefacts WHERE id = 'before'").run()
  expect(await db.prepare('SELECT count(*) AS n FROM comments').first('n')).toBe(0)
  expect(await db.prepare("SELECT number FROM revisions WHERE artefact_id = 'after'").first('number')).toBe(1)
})

it('enforces thread identity, member references, tombstones and character limits', async () => {
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    artefact.bind('one'),
    artefact.bind('two'),
    comment.bind('root', 'one', null, 'shared', '{}', 'Root', 'open'),
    comment.bind('reply', 'one', 'root', 'shared', null, 'Reply', null),
    comment.bind('long', 'one', null, 'internal', '{}', '😀'.repeat(5000), 'open'),
  ])
  const invalid = [
    comment.bind('nested', 'one', 'reply', 'shared', null, 'Text', null),
    comment.bind('other-artefact', 'two', 'root', 'shared', null, 'Text', null),
    comment.bind('other-scope', 'one', 'root', 'internal', null, 'Text', null),
    comment.bind('unknown-parent', 'one', 'missing', 'shared', null, 'Text', null),
    comment.bind('bad-scope', 'one', null, 'public', '{}', 'Text', 'open'),
    comment.bind('bad-status', 'one', null, 'shared', '{}', 'Text', 'other'),
    comment.bind('reply-status', 'one', 'root', 'shared', null, 'Text', 'open'),
    comment.bind('reply-target', 'one', 'root', 'shared', '{}', 'Text', null),
    comment.bind('empty', 'one', null, 'shared', '{}', '', 'open'),
    comment.bind('nul', 'one', null, 'shared', '{}', `a\0${'x'.repeat(5000)}`, 'open'),
    comment.bind('too-long', 'one', null, 'shared', '{}', '😀'.repeat(5001), 'open'),
    comment.bind('large-target', 'one', null, 'shared', `{"x":"${'x'.repeat(4090)}"}`, 'Text', 'open'),
    comment.bind('missing-target', 'one', null, 'shared', null, 'Text', 'open'),
    comment.bind('malformed-target', 'one', null, 'shared', '{', 'Text', 'open'),
    comment.bind('array-target', 'one', null, 'shared', '[]', 'Text', 'open'),
    db.prepare("UPDATE comments SET scope = 'internal' WHERE id = 'root'"),
    db.prepare(`INSERT INTO comments (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
      VALUES ('unknown-author', 'one', 1, 'missing', 'shared', '{}', 'Text', 'open', 1)`),
    db.prepare("UPDATE comments SET body = NULL, deleted_at = 2, deleted_by = 'missing' WHERE id = 'reply'"),
    db.prepare(`INSERT INTO comments (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
      VALUES ('bad-revision', 'one', 1.5, 'member', 'shared', '{}', 'Text', 'open', 1)`),
    db.prepare(`INSERT INTO comments (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
      VALUES ('missing-body', 'one', 1, 'member', 'shared', '{}', NULL, 'open', 1)`),
    db.prepare("UPDATE comments SET parent_id = 'reply' WHERE id = 'root'"),
    db.prepare("UPDATE comments SET author_id = 'missing' WHERE id = 'reply'"),
    db.prepare("UPDATE comments SET deleted_at = 2, deleted_by = 'member' WHERE id = 'reply'"),
    db.prepare(
      "UPDATE comments SET status = 'resolved', resolved_by = 'missing', resolved_at = 2 WHERE id = 'root'",
    ),
  ]
  for (const statement of invalid) await expect(statement.run()).rejects.toThrow()
  await db
    .prepare("UPDATE comments SET body = NULL, deleted_at = 2, deleted_by = 'member' WHERE id = 'root'")
    .run()
  expect(await db.prepare("SELECT body FROM comments WHERE id = 'root'").first('body')).toBeNull()
  expect(await db.prepare("SELECT parent_id FROM comments WHERE id = 'reply'").first('parent_id')).toBe(
    'root',
  )
})

it('drains at most 256 comments per step, replies before roots, and retains posting audit', async () => {
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    artefact.bind('purge'),
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO comments (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
      SELECT 'root-' || i, 'purge', 1, 'member', 'shared', '{}', 'Root', 'open', i FROM n`),
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO comments (id, artefact_id, revision, author_id, parent_id, scope, body, created_at)
      SELECT 'reply-' || i, 'purge', 1, 'member', 'root-1', 'shared', 'Reply', i FROM n`),
    db.prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      VALUES ('audit', 1, 'member', 'comment.create', 'purge', '{}')`),
    db.prepare("UPDATE artefacts SET deleted_at = 2 WHERE id = 'purge'"),
  ])
  const config = configuration(configuredEnv())
  const member = await db
    .prepare("SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = 'member'")
    .first<Member>()
  if (!config || !member) throw new Error('Expected configuration and member')
  const core = { env: configuredEnv(), config }
  const roots = () =>
    db.prepare('SELECT count(*) AS n FROM comments WHERE parent_id IS NULL').first<number>('n')
  const replies = () =>
    db.prepare('SELECT count(*) AS n FROM comments WHERE parent_id IS NOT NULL').first<number>('n')
  expect(await purgeArtefact(core, member, 'purge')).toEqual({ done: false })
  expect([await roots(), await replies()]).toEqual([300, 44])
  expect(await resumeArtefactPurge(core, 'purge')).toEqual({ done: false })
  expect([await roots(), await replies()]).toEqual([300, 0])
  expect(await resumeArtefactPurge(core, 'purge')).toEqual({ done: false })
  expect(await roots()).toBe(44)
  expect(await resumeArtefactPurge(core, 'purge')).toEqual({ done: true })
  expect(await roots()).toBe(0)
  expect(await db.prepare("SELECT id FROM artefacts WHERE id = 'purge'").first()).toBeNull()
  expect(await db.prepare("SELECT member_id FROM audit_log WHERE id = 'audit'").first('member_id')).toBe(
    'member',
  )
})
