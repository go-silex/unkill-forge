import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { readSession } from '../src/core'
import { startIdentitySession } from '../src/core/admission'
import { localRuntime } from './local-runtime'
import { reset } from './storage'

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

it('replays a previously approved pending snapshot and preserves retirement after later removal', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0025_identity_cutovers.sql'),
  )
  await db.batch([
    db.prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES ('restored', 'human', 'Restored', 'viewer', 'pending', 1)`),
    db.prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
      VALUES ('google', 'original-subject', 'restored', 0, 1)`),
  ])
  await applyD1Migrations(db, TEST_MIGRATIONS)

  // Replay takes place with no sign-in traffic, using the confirmed historical status.
  await db
    .prepare(`UPDATE members SET status = 'active', removed_at = NULL WHERE id = 'restored'
    AND EXISTS (SELECT 1 FROM identities WHERE member_id = members.id
      AND provider = 'google' AND subject = 'original-subject')`)
    .run()
  for (const pair of [
    ['google', 'original-subject', 'intermediate', 'intermediate-subject'],
    ['intermediate', 'intermediate-subject', 'final', 'final-subject'],
  ]) {
    await db
      .prepare(`INSERT INTO identity_cutovers
      (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
      VALUES ('restored', ?, ?, ?, ?, 'verified-restore-record')`)
      .bind(...pair)
      .run()
  }

  // Reconcile current status before letting any identity attempt admission.
  await db.prepare("UPDATE members SET status = 'removed', removed_at = 2 WHERE id = 'restored'").run()
  expect(
    await db.prepare("SELECT provider, subject FROM identities WHERE member_id = 'restored'").first(),
  ).toEqual({ provider: 'final', subject: 'final-subject' })

  for (const [provider, subject] of [
    ['google', 'original-subject'],
    ['intermediate', 'intermediate-subject'],
    ['final', 'final-subject'],
  ]) {
    const now = Date.now()
    const result = await startIdentitySession(localRuntime(db), {
      provider,
      subject,
      name: 'Restored',
      email: null,
      emailVerified: false,
      now,
      sid: null,
      sessionHash: `restore-${provider}`,
      inviteHash: null,
      flowGeneration: 3,
      flowCreatedAt: now,
      authTime: now,
      expiresAt: now + 60_000,
      adminEmails: [],
      affiliation: 'internal',
      autoJoin: true,
      accessRequests: true,
    })
    expect(result).toBe('refused')
  }
})
