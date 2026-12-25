import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { activeMember, hashSecret } from '../src/core'
import { useApiToken } from '../src/core/admin'
import { startIdentitySession } from '../src/core/admission'
import { localRuntime } from './local-runtime'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const audienceMigration = '0017_audiences.sql'

function insertOldMember(id: string, kind: 'human' | 'bot', role: 'viewer' | 'publisher' | 'admin') {
  return db
    .prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES (?, ?, ?, ?, 'active', 1)",
    )
    .bind(id, kind, id, role)
}

function insertOldArtefact(id: string) {
  return db
    .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
      VALUES (?, ?, 'Test artefact', 'private', 1, 'publisher', 1, 1)`)
    .bind(id, id)
}

async function insertOldToken(id: string, memberId: string, letter: string, revokedAt: number | null = null) {
  const token = `fgt_${letter.repeat(43)}`
  await db
    .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at, revoked_at)
      VALUES (?, ?, 'Old token', ?, ?, 1, ?)`)
    .bind(id, memberId, token.slice(0, 12), await hashSecret(token), revokedAt)
    .run()
  return token
}

it('upgrades existing rows and keeps earlier named-column writes working during rollout', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < audienceMigration),
  )
  await db.batch([
    insertOldMember('admin', 'human', 'admin'),
    insertOldMember('old-human', 'human', 'viewer'),
    insertOldMember('old-bot', 'bot', 'viewer'),
    insertOldMember('publisher', 'human', 'publisher'),
    insertOldArtefact('before-upgrade'),
  ])
  const dormantToken = await insertOldToken('dormant', 'old-human', 'a')
  await insertOldToken('already-revoked', 'old-human', 'b', 42)
  const workingBotToken = await insertOldToken('bot-token', 'old-bot', 'c')
  const workingPublisherToken = await insertOldToken('publisher-token', 'publisher', 'd')

  await applyD1Migrations(db, TEST_MIGRATIONS)
  expect(await db.prepare("SELECT role FROM members WHERE id = 'old-human'").first('role')).toBe('viewer')
  expect(await activeMember(db, 'old-human')).toMatchObject({ role: 'member', affiliation: 'internal' })
  expect(await activeMember(db, 'old-bot')).toMatchObject({ role: 'member', affiliation: 'internal' })
  expect(await useApiToken(db, dormantToken, Date.now())).toBeNull()
  expect(
    await db.prepare("SELECT revoked_at FROM api_tokens WHERE id = 'already-revoked'").first('revoked_at'),
  ).toBe(42)
  expect(await useApiToken(db, workingBotToken, Date.now())).toMatchObject({ memberId: 'old-bot' })
  expect(await useApiToken(db, workingPublisherToken, Date.now())).toMatchObject({ memberId: 'publisher' })

  await db.batch([
    insertOldArtefact('during-rollout'),
    insertOldMember('new-old-viewer', 'human', 'viewer'),
    db.prepare(`INSERT INTO invites (token_hash, role, created_by, created_at, expires_at)
      VALUES ('old-invite', 'viewer', 'admin', 1, unixepoch('subsec') * 1000 + 60000)`),
    db.prepare("UPDATE members SET role = 'viewer' WHERE id = 'publisher'"),
    db.prepare("UPDATE members SET role = 'publisher' WHERE id = 'publisher'"),
  ])
  const artefacts = await db.prepare('SELECT owner_id, internal_access FROM artefacts ORDER BY id').all()
  expect(artefacts.results).toEqual([
    { owner_id: 'publisher', internal_access: 'editor' },
    { owner_id: 'publisher', internal_access: 'editor' },
  ])
  expect(await activeMember(db, 'new-old-viewer')).toMatchObject({ role: 'member', affiliation: 'internal' })
  expect(await useApiToken(db, workingPublisherToken, Date.now())).toBeNull()
  expect(
    await db.prepare("SELECT affiliation, role FROM invites WHERE token_hash = 'old-invite'").first(),
  ).toEqual({
    affiliation: 'internal',
    role: 'viewer',
  })
  const now = Date.now()
  const admitted = await startIdentitySession(localRuntime(db), {
    provider: 'team',
    subject: 'rollout-guest',
    name: 'Rollout guest',
    email: 'guest@example.com',
    emailVerified: true,
    adminEmails: [],
    inviteHash: 'old-invite',
    flowGeneration: 0,
    flowCreatedAt: now,
    now,
    affiliation: null,
    autoJoin: false,
    accessRequests: true,
    sessionHash: crypto.randomUUID(),
    sid: null,
    expiresAt: now + 60_000,
    authTime: now,
  })
  if (typeof admitted === 'string') throw new Error('Expected to start a session')
  expect(admitted).toMatchObject({ status: 'active', role: 'member', affiliation: 'internal' })
  expect(await db.prepare('SELECT role FROM members WHERE id = ?').bind(admitted.id).first('role')).toBe(
    'publisher',
  )
})
