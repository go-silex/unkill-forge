import { applyD1Migrations, type D1Migration, env, reset } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { readSession } from '../src/core'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

it('keeps existing sessions and the previous Worker’s identity writes working after migration', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0025_identity_cutovers.sql'),
  )
  await db.batch([
    db.prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES ('existing', 'human', 'Existing', 'publisher', 'active', 1),
        ('legacy-write', 'human', 'Legacy write', 'publisher', 'active', 1)`),
    db.prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
      VALUES ('google', 'existing', 'existing', 'existing@example.test', 1, 1)`),
    db.prepare(`INSERT INTO sessions
      (id_hash, member_id, provider, subject, auth_time, created_at, validated_at, expires_at, generation)
      VALUES ('existing-session', 'existing', 'google', 'existing', 1, 1, 1, 100, 0)`),
  ])

  await applyD1Migrations(db, TEST_MIGRATIONS)
  expect(await readSession(db, 'existing-session', 2)).toMatchObject({
    provider: 'google',
    loginHint: 'existing@example.test',
    member: { id: 'existing', role: 'member' },
  })
  await db.batch([
    db.prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
      VALUES ('google', 'legacy-write', 'legacy-write', NULL, 0, 3)`),
    db.prepare(`INSERT INTO sessions
      (id_hash, member_id, provider, subject, auth_time, created_at, validated_at, expires_at, generation)
      VALUES ('legacy-session', 'legacy-write', 'google', 'legacy-write', 3, 3, 3, 100, 0)`),
  ])
  expect(await readSession(db, 'legacy-session', 4)).toMatchObject({
    provider: 'google',
    loginHint: 'legacy-write',
    member: { id: 'legacy-write', role: 'member' },
  })
})
