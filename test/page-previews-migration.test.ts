import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const before = TEST_MIGRATIONS.filter(({ name }) => name < '0031_page_previews.sql')
const through = TEST_MIGRATIONS.filter(({ name }) => name <= '0031_page_previews.sql')

// Synthetic populated instance: members, sessions, live, deleted and covered artefacts.
const seed = [
  `INSERT INTO members (id, kind, name, email, role, status, created_at, generation, affiliation)
    VALUES ('admin', 'human', 'Admin', 'admin@example.test', 'admin', 'active', 1, 1, 'internal')`,
  `INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
    VALUES ('team', 'subject', 'admin', 1, 0)`,
  `INSERT INTO sessions (id_hash, member_id, provider, subject, auth_time, created_at, validated_at, expires_at, generation)
    VALUES ('session', 'admin', 'team', 'subject', 0, 0, 0, 9999999999999, 1)`,
  `WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 40)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at,
      owner_id, internal_access, deleted_at)
    SELECT printf('a%03d', i), printf('doc-%03d', i), printf('Doc %03d', i), 'private', 1, 'admin', i, i,
      'admin', 'reader', CASE WHEN i % 7 = 0 THEN i END FROM n`,
  `INSERT INTO generated_covers (artefact_id, revision, retry_at, jpeg)
    SELECT id, 1, NULL, X'FFD8FF00' FROM artefacts WHERE rowid % 2 = 0`,
]
const reads = [
  'SELECT * FROM members ORDER BY rowid',
  'SELECT * FROM sessions ORDER BY rowid',
  'SELECT * FROM artefacts ORDER BY rowid',
  'SELECT * FROM generated_covers ORDER BY rowid',
]
const rows = async () => (await db.batch(reads.map((sql) => db.prepare(sql)))).map(({ results }) => results)
const otherSchema = async () =>
  (
    await db
      .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
        WHERE tbl_name NOT IN ('page_previews', 'd1_migrations') AND name NOT LIKE 'sqlite_stat%' ORDER BY name`)
      .all()
  ).results
const previewSchema = async () =>
  (await db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'page_previews' ORDER BY name`).all())
    .results
const integrity = async () => {
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  expect(await db.prepare('PRAGMA quick_check').first('quick_check')).toBe('ok')
}
const issue = (token: string, artefact: string, expires: number) =>
  db
    .prepare(`INSERT INTO page_previews
      (token_hash, session_hash, operation_id, artefact_id, revision, generated, expires_at)
      VALUES (?, 'session', 'op-1', ?, 1, 0, ?)`)
    .bind(token, artefact, expires)
    .run()

it('adds only the continuation table to fresh and populated databases', async () => {
  await reset()
  await applyD1Migrations(db, before)
  await db.batch(seed.map((sql) => db.prepare(sql)))
  const data = await rows()
  const objects = await otherSchema()
  await applyD1Migrations(db, through)
  expect(await rows()).toEqual(data)
  expect(await otherSchema()).toEqual(objects)
  expect(await db.prepare('SELECT count(*) AS n FROM page_previews').first('n')).toBe(0)
  await integrity()

  const upgraded = await previewSchema()
  expect(upgraded).toHaveLength(4) // table, primary key and two indexes
  await reset()
  await applyD1Migrations(db, TEST_MIGRATIONS)
  expect(await previewSchema()).toEqual(upgraded)
  await integrity()
})

it('keeps the previous Worker’s artefact, session and cover writes working beside continuations', async () => {
  await reset()
  await applyD1Migrations(db, before)
  await db.batch(seed.map((sql) => db.prepare(sql)))
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await issue('t1', 'a001', 2)
  await issue('t2', 'a002', 2)

  // The previous Worker knows nothing of the table: its deletions, revocations, cover writes and
  // publications still commit, and a hard delete takes the artefact's continuations with it.
  await db.batch([
    db.prepare(`UPDATE artefacts SET deleted_at = 1 WHERE id = 'a002'`),
    db.prepare(`UPDATE artefacts SET current_revision = 2 WHERE id = 'a003'`),
    db.prepare(
      `UPDATE generated_covers SET revision = 2, jpeg = NULL, retry_at = 1 WHERE artefact_id = 'a002'`,
    ),
    db.prepare(`UPDATE sessions SET revoked_at = 1 WHERE id_hash = 'session'`),
    db.prepare(`DELETE FROM artefacts WHERE id = 'a001'`),
  ])
  expect(
    (await db.prepare('SELECT token_hash FROM page_previews ORDER BY token_hash').all()).results,
  ).toEqual([{ token_hash: 't2' }])
  await db.prepare(`DELETE FROM sessions WHERE id_hash = 'session'`).run()
  await integrity()

  // The schema refuses a continuation without its document, a valid revision or cover flag.
  await expect(issue('t3', 'missing', 2)).rejects.toThrow()
  await expect(
    db
      .prepare(`INSERT INTO page_previews
        (token_hash, session_hash, operation_id, artefact_id, revision, generated, expires_at)
        VALUES ('t4', 's', 'op', 'a004', 0, 2, 1)`)
      .run(),
  ).rejects.toThrow()
})
