import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { purgeArtefact, resumeArtefactPurge } from '../src/core/purge'
import { configuredEnv } from './http'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

beforeEach(async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0024_favourites.sql'),
  )
  await db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
    VALUES ('admin', 'human', 'Admin', 'admin', 'active', 1)`)
    .run()
})

it('allows old Worker inserts and hard deletes after upgrading the database', async () => {
  const oldInsert =
    db.prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    VALUES (?1, ?1, 'Example', 'private', 0, 'admin', 1, 1)`)
  await oldInsert.bind('before').run()
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await oldInsert.bind('after').run()
  await db
    .prepare(`INSERT INTO artefact_favourites (member_id, artefact_id)
    VALUES ('admin', 'before'), ('admin', 'after')`)
    .run()
  await db.prepare("DELETE FROM artefacts WHERE id = 'before'").run()
  expect(
    await db
      .prepare("SELECT artefact_id FROM artefact_favourites WHERE member_id = 'admin'")
      .first('artefact_id'),
  ).toBe('after')
  expect(await db.prepare("SELECT owner_id FROM artefacts WHERE id = 'after'").first('owner_id')).toBe(
    'admin',
  )
})

it('drains at most 256 favourites per purge step without affecting another artefact', async () => {
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    db.prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, deleted_at)
      VALUES ('purge', 'purge', 'Purge', 'private', 0, 'admin', 1, 1, 2),
        ('keep', 'keep', 'Keep', 'private', 0, 'admin', 1, 1, NULL)`),
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO members (id, kind, name, role, status, created_at)
      SELECT 'member-' || i, 'human', 'Member', 'viewer', 'active', 1 FROM n`),
    db.prepare(`INSERT INTO artefact_favourites (member_id, artefact_id)
      SELECT id, 'purge' FROM members WHERE id LIKE 'member-%'`),
    db.prepare("INSERT INTO artefact_favourites (member_id, artefact_id) VALUES ('admin', 'keep')"),
  ])
  const config = configuration(configuredEnv())
  const member = await db
    .prepare("SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = 'admin'")
    .first<Member>()
  if (!config || !member) throw new Error('Expected configuration and member')
  const runtime = { env: configuredEnv(), config }
  expect(await purgeArtefact(runtime, member, 'purge')).toEqual({ done: false })
  expect(
    await db.prepare("SELECT count(*) AS n FROM artefact_favourites WHERE artefact_id = 'purge'").first('n'),
  ).toBe(44)
  expect(await db.prepare("SELECT id FROM artefacts WHERE id = 'purge'").first('id')).toBe('purge')
  expect(await resumeArtefactPurge(runtime, 'purge')).toEqual({ done: true })
  expect(await db.prepare("SELECT id FROM artefacts WHERE id = 'purge'").first()).toBeNull()
  expect(
    await db.prepare("SELECT count(*) AS n FROM artefact_favourites WHERE artefact_id = 'purge'").first('n'),
  ).toBe(0)
  expect(
    await db
      .prepare("SELECT member_id FROM artefact_favourites WHERE artefact_id = 'keep'")
      .first('member_id'),
  ).toBe('admin')
})
