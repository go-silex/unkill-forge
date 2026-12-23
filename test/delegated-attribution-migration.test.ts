import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

// Members, the tables that reference it, and the artefact history below them.
const reads = [
  'SELECT * FROM members ORDER BY id',
  'SELECT * FROM identities',
  'SELECT * FROM sessions',
  'SELECT * FROM api_tokens ORDER BY id',
  'SELECT * FROM audit_log',
  'SELECT * FROM artefacts',
  'SELECT * FROM revisions',
  'SELECT * FROM files',
  'SELECT * FROM invites',
  'SELECT * FROM groups',
  'SELECT * FROM group_members',
  'SELECT * FROM group_managers',
  'SELECT * FROM artefact_grants',
  'SELECT * FROM comments',
  'SELECT * FROM artefact_favourites',
  'SELECT * FROM identity_cutovers',
  'SELECT * FROM workspace_admin_pins',
]
const snapshot = async () =>
  (await db.batch(reads.map((sql) => db.prepare(sql)))).map(({ results }) => results)
const schemaObjects = () =>
  db
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('members', 'members_delegated', 'd1_migrations')
        AND name NOT LIKE 'delegated_member_%' ORDER BY name`)
    .all()
    .then(({ results }) => results)

const legacyRows = [
  `INSERT INTO members (id, kind, name, email, role, status, created_at, generation, affiliation)
    VALUES ('admin', 'human', 'Admin', 'admin@example.test', 'admin', 'active', 1, 1, 'internal'),
      ('guest', 'human', 'Guest', 'guest@example.test', 'viewer', 'active', 2, 1, 'external'),
      ('robot', 'bot', 'Robot', NULL, 'publisher', 'active', 3, 1, 'internal')`,
  `INSERT INTO members (id, kind, name, role, status, created_at, created_by, removed_at, generation)
    VALUES ('former', 'human', 'Former', 'publisher', 'removed', 4, 'admin', 5, 2)`,
  `INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
    VALUES ('oidc', 'admin-subject', 'admin', 'admin@example.test', 1, 1),
      ('oidc', 'guest-subject', 'guest', 'guest@example.test', 1, 1)`,
  `INSERT INTO sessions (id_hash, member_id, provider, subject, auth_time, created_at, validated_at, expires_at,
    generation) VALUES ('session', 'admin', 'oidc', 'admin-subject', 1, 1, 1, 9999999999999, 1)`,
  `INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
    VALUES ('token', 'robot', 'Robot token', 'fgt_robot', 'robot-hash', 1),
      ('guest-token', 'guest', 'Guest token', 'fgt_guest', 'guest-hash', 1),
      ('admin-token', 'admin', 'Admin token', 'fgt_admin', 'admin-hash', 1)`,
  `INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
    VALUES ('doc', 'doc', 'Doc', 'private', 1, 'robot', 1, 2, 'former')`,
  `INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES ('doc', 1, 'robot', 1)`,
  `INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
    VALUES ('doc', 1, 'index.html', 'sha', 1, 'text/html')`,
  `INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
    VALUES ('team', 'team', 'Team', 'internal', 'admin', 1)`,
  `INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES ('team', 'admin', 'admin', 1)`,
  `INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES ('team', 'admin', 'admin', 1)`,
  `INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
    VALUES ('doc', 'team', 'editor', 'admin', 1)`,
  `INSERT INTO comments (id, artefact_id, revision, author_id, scope, target_json, body, status, created_at)
    VALUES ('c', 'doc', 1, 'guest', 'shared', '{}', 'Hello', 'open', 1)`,
  `INSERT INTO artefact_favourites (member_id, artefact_id) VALUES ('guest', 'doc')`,
  `INSERT INTO audit_log (id, at, member_id, action, detail_json) VALUES ('audit', 1, 'admin', 'member.bootstrap', '{}')`,
]

it('rebuilds members on a populated database without changing rows, references or triggers', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0029_delegated_attribution.sql'),
  )
  await db.batch(legacyRows.map((sql) => db.prepare(sql)))
  const [members = [], ...rest] = await snapshot()
  const objects = await schemaObjects()
  expect(await db.prepare('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 })

  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name <= '0029_delegated_attribution.sql'),
  )
  expect(await snapshot()).toEqual([
    members.map((row) => ({
      ...(row as object),
      delegated_instance: null,
      delegated_kind: null,
      delegated_subject: null,
    })),
    ...rest,
  ])
  expect(await schemaObjects()).toEqual(objects)
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  expect(await db.prepare('PRAGMA quick_check').first('quick_check')).toBe('ok')

  // The previous Worker's member writes still apply, defaults included.
  await db
    .prepare(`INSERT INTO members (id, kind, name, email, role, status, created_at)
      VALUES ('newcomer', 'human', 'Newcomer', 'new@example.test', 'viewer', 'pending', 6)`)
    .run()
  expect(
    await db.prepare("SELECT affiliation, generation FROM members WHERE id = 'newcomer'").first(),
  ).toEqual({
    affiliation: 'internal',
    generation: 0,
  })
  await expect(
    db
      .prepare(
        "INSERT INTO members (id, kind, name, status, created_at) VALUES ('roleless', 'human', 'X', 'active', 7)",
      )
      .run(),
  ).rejects.toThrow()

  // Recreated triggers still fire: viewer token revocation, removal and identity cutover.
  await db.prepare("UPDATE members SET role = 'viewer' WHERE id = 'admin'").run()
  expect(await db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL').first('n')).toBe(2)
  await db.prepare("UPDATE members SET status = 'removed' WHERE id = 'admin'").run()
  expect(await db.prepare('SELECT revoked_at IS NOT NULL AS revoked FROM sessions').first('revoked')).toBe(1)
  expect(await db.prepare('SELECT COUNT(*) AS n FROM group_members').first('n')).toBe(0)
  expect(await db.prepare("SELECT generation FROM members WHERE id = 'admin'").first('generation')).toBe(3)
  await db.prepare("UPDATE members SET status = 'active' WHERE id = 'former'").run()
  await db
    .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
      VALUES ('oidc', 'former-subject', 'former', 0, 1)`)
    .run()
  await db
    .prepare(`INSERT INTO identity_cutovers (source_provider, source_subject, target_provider, target_subject,
      member_id, approval_ref) VALUES ('oidc', 'former-subject', 'next', 'former-next', 'former', 'approved')`)
    .run()
  expect(
    await db.prepare("SELECT provider FROM identities WHERE member_id = 'former'").first('provider'),
  ).toBe('next')
  await db
    .prepare(`INSERT INTO login_flows (state_hash, browser_hash, provider, return_path, created_at, expires_at)
      VALUES ('flow', 'b', 'oidc', '/', 1, 2)`)
    .run()
  expect(
    await db
      .prepare("SELECT generation FROM login_flow_metadata WHERE state_hash = 'flow'")
      .first('generation'),
  ).toBe(4)
})
