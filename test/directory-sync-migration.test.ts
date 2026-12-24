import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

const snapshot = () =>
  Promise.all([
    db.prepare('SELECT * FROM groups').all(),
    db.prepare('SELECT * FROM group_members').all(),
    db.prepare('SELECT * FROM group_managers').all(),
    db.prepare('SELECT * FROM invite_groups').all(),
    db.prepare('SELECT artefact_id, group_id, access, granted_by, granted_at FROM artefact_grants').all(),
  ])

it('preserves legacy rows and dependent triggers with foreign keys enabled', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0027_directory_sync.sql'),
  )
  await db.batch([
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES ('owner', 'human', 'Owner', 'admin', 'active', 1), ('member', 'human', 'Member', 'publisher', 'active', 2)",
    ),
    db.prepare("INSERT INTO identities VALUES ('source', 'subject', 'member', NULL, 0, 1)"),
    db.prepare("INSERT INTO groups VALUES ('g', 'legacy', 'Legacy', 'internal', 'source', 'owner', 3)"),
    db.prepare("INSERT INTO group_members VALUES ('g', 'member', 'owner', 4)"),
    db.prepare("INSERT INTO group_managers VALUES ('g', 'member', 'owner', 5)"),
    db.prepare(
      "INSERT INTO invites (token_hash, role, created_by, created_at, expires_at) VALUES ('invite', 'viewer', 'owner', 6, 99)",
    ),
    db.prepare("INSERT INTO invite_groups VALUES ('invite', 'g')"),
    db.prepare(
      "INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at) VALUES ('a', 'artefact', 'Artefact', 'private', 0, 'owner', 7, 8)",
    ),
    db.prepare("INSERT INTO artefact_grants VALUES ('a', 'g', 'editor', 'owner', 9)"),
  ])
  const before = await snapshot()
  expect(await db.prepare('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 })
  await applyD1Migrations(db, TEST_MIGRATIONS)
  const after = await snapshot()
  expect(after[0].results).toEqual(before[0].results.map((row) => ({ ...row, kind: null, status: 'active' })))
  for (let i = 1; i < before.length; i++) expect(after[i].results).toEqual(before[i].results)
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])

  await db
    .prepare(
      "INSERT INTO identity_cutovers (source_provider, source_subject, target_provider, target_subject, member_id, approval_ref) VALUES ('source', 'subject', 'target', 'new-subject', 'member', 'approved')",
    )
    .run()
  expect((await db.prepare('SELECT * FROM group_members').all()).results).toEqual([])
  await db.prepare("INSERT INTO group_members VALUES ('g', 'member', 'owner', 10)").run()
  await db.prepare("UPDATE members SET status = 'removed' WHERE id = 'member'").run()
  expect((await db.prepare('SELECT * FROM group_members').all()).results).toEqual([])
  expect((await db.prepare('SELECT * FROM group_managers').all()).results).toEqual([])
})

it('enforces binding coherence, immutable affiliation, and atomic archive cleanup', async () => {
  await reset()
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES ('m', 'human', 'Member', 'publisher', 'active', 1)",
    ),
    db.prepare(
      "INSERT INTO groups (id, slug, name, affiliation, provider, created_at) VALUES ('g', 'group', 'Group', 'internal', 'source', 1)",
    ),
    db.prepare("INSERT INTO group_members VALUES ('g', 'm', NULL, 1)"),
  ])
  await expect(
    db.prepare("INSERT INTO group_bindings VALUES ('g', 'other', 'unit', 'one', 1)").run(),
  ).rejects.toThrow()
  await db.prepare("INSERT INTO group_bindings VALUES ('g', 'source', 'unit', 'one', 1)").run()
  await expect(
    db.prepare("UPDATE group_bindings SET source_id = 'other' WHERE group_id = 'g'").run(),
  ).rejects.toThrow()
  await expect(db.prepare("UPDATE groups SET provider = NULL WHERE id = 'g'").run()).rejects.toThrow()
  await expect(
    db.prepare("UPDATE groups SET affiliation = 'external' WHERE id = 'g'").run(),
  ).rejects.toThrow()
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'g'").run()
  expect((await db.prepare('SELECT * FROM group_members').all()).results).toEqual([])
  expect(
    await db
      .prepare(
        "SELECT member_id, json_extract(detail_json, '$.memberId') AS target FROM audit_log WHERE action = 'group.member.remove'",
      )
      .first(),
  ).toEqual({ member_id: null, target: 'm' })
  await db.batch([
    db.prepare("DELETE FROM group_bindings WHERE group_id = 'g'"),
    db.prepare("UPDATE groups SET provider = NULL WHERE id = 'g'"),
  ])
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
})
