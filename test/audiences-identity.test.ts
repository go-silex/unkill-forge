import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration, type Runtime } from '../src/config'
import { activeMember, hashSecret, readSession } from '../src/core'
import { changeMember, createApiToken, createBot, listMembers, useApiToken } from '../src/core/admin'
import { startIdentitySession } from '../src/core/admission'
import { createInvite, listInvites } from '../src/core/invites'
import { grantMember } from '../src/core/oauth-grants'
import { createOwnToken, listOwnTokens, revokeOwnToken } from '../src/core/own-tokens'
import { putUiFlash, takeUiFlash } from '../src/core/ui-flash'
import { configuredEnv, setupStorage } from './http'
import { localRuntime } from './local-runtime'

setupStorage()
const { DB: db } = env as typeof env & { DB: D1Database }
const provider = 'team'

async function signIn(
  subject: string,
  inviteHash: string | null = null,
  autoJoin = false,
  sessionHash = crypto.randomUUID(),
) {
  const now = Date.now()
  const member = await startIdentitySession(localRuntime(db), {
    provider,
    subject,
    name: subject,
    email: `${subject}@example.com`,
    emailVerified: true,
    adminEmails: ['owner@example.com'],
    autoJoin,
    accessRequests: true,
    affiliation: null,
    inviteHash,
    flowGeneration: 0,
    flowCreatedAt: now,
    authTime: now,
    sid: null,
    sessionHash,
    expiresAt: now + 60_000,
    now,
  })
  if (typeof member === 'string') throw new Error('Expected to start a session')
  return member
}

async function storedRole(id: string) {
  return db.prepare('SELECT role FROM members WHERE id = ?').bind(id).first('role')
}

async function browserSession(subject: string) {
  const idHash = crypto.randomUUID()
  await signIn(subject, null, false, idHash)
  const session = await readSession(db, idHash, Date.now())
  if (!session) throw new Error('Expected an active session')
  return session
}

it('keeps normalized roles and updates live sessions, OAuth grants and tokens on a change of affiliation', async () => {
  const owner = await signIn('owner')
  const legacy = await signIn('legacy', null, true)
  expect(await storedRole(legacy.id)).toBe('publisher')
  await db.prepare("UPDATE members SET role = 'viewer' WHERE id = ?").bind(legacy.id).run()
  const oldRoleSession = await browserSession('legacy')
  expect(oldRoleSession.member).toMatchObject({ role: 'member', affiliation: 'internal' })
  const issuer = { id: legacy.id, generation: oldRoleSession.generation }
  const token = await createOwnToken(db, issuer, 'Former viewer', Date.now())
  if (!token) throw new Error('Expected an internal member token')
  expect(await useApiToken(db, token, Date.now())).toMatchObject({ memberId: legacy.id })
  const grant = {
    memberId: legacy.id,
    provider,
    subject: 'legacy',
    sid: null,
    grantedAt: Date.now(),
    generation: 0,
  }
  expect(await grantMember(db, grant, 'test-grant')).toMatchObject({
    role: 'member',
    affiliation: 'internal',
  })

  const now = Date.now()
  expect(
    await changeMember(
      localRuntime(db),
      owner.id,
      legacy.id,
      'affiliation',
      undefined,
      now,
      'active',
      'external',
    ),
  ).toBe(true)
  expect(await storedRole(legacy.id)).toBe('viewer')
  expect(await useApiToken(db, token, now)).toBeNull()
  await expect(listOwnTokens(db, legacy.id)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await createOwnToken(db, issuer, 'Denied', now)).toBeNull()
  expect((await readSession(db, oldRoleSession.idHash, now))?.member.affiliation).toBe('external')
  expect(await grantMember(db, grant, 'test-grant')).toMatchObject({
    role: 'member',
    affiliation: 'external',
  })
  expect(
    await db
      .prepare("SELECT detail_json FROM audit_log WHERE action = 'member.affiliation'")
      .first('detail_json'),
  ).toBe(JSON.stringify({ id: legacy.id, affiliation: 'external' }))
  expect(await changeMember(localRuntime(db), owner.id, legacy.id, 'role', 'admin', now)).toBe(false)
  expect(
    await changeMember(
      localRuntime(db),
      owner.id,
      owner.id,
      'affiliation',
      undefined,
      now,
      'active',
      'external',
    ),
  ).toBe(false)

  expect(
    await changeMember(
      localRuntime(db),
      owner.id,
      legacy.id,
      'affiliation',
      undefined,
      now,
      'active',
      'internal',
    ),
  ).toBe(true)
  expect(await storedRole(legacy.id)).toBe('publisher')
  expect(await useApiToken(db, token, now)).toBeNull()
  const next = await createOwnToken(db, issuer, 'New token', now)
  if (!next) throw new Error('Expected a new internal token')
  const page = await listOwnTokens(db, legacy.id)
  const active = page.tokens.find(({ revokedAt }) => revokedAt === null)
  expect(page.tokens.find(({ name }) => name === 'Former viewer')?.revokedAt).toEqual(expect.any(Number))
  if (!active) throw new Error('Expected the new token in its owner’s list')
  expect(await revokeOwnToken(db, legacy.id, active.id, now)).toBe(true)
  expect(await useApiToken(db, next, now)).toBeNull()
})

it.each([
  { githubProviders: [provider], preserved: true, source: 'configured GitHub' },
  { githubProviders: ['another-provider'], preserved: false, source: 'unconfigured' },
])(
  'handles existing credentials on manual promotion of a $source identity',
  async ({ githubProviders, preserved }) => {
    const owner = await signIn('owner')
    const member = await signIn('member', null, true)
    const session = await browserSession('member')
    const issuer = { id: member.id, generation: session.generation }
    const now = Date.now()
    const token = await createOwnToken(db, issuer, 'Before promotion', now)
    if (!token) throw new Error('Expected an internal member token')
    const grant = {
      memberId: member.id,
      provider,
      subject: 'member',
      sid: null,
      grantedAt: now,
      generation: session.generation,
    }
    expect(
      await changeMember(
        localRuntime(db),
        owner.id,
        member.id,
        'role',
        'admin',
        now,
        'active',
        undefined,
        githubProviders,
      ),
    ).toBe(true)
    expect(await storedRole(member.id)).toBe('admin')
    const retainedSession = await readSession(db, session.idHash, now)
    const retainedToken = await useApiToken(db, token, now)
    const retainedGrant = await grantMember(db, grant, 'test-grant')
    if (preserved) {
      expect(retainedSession?.member.role).toBe('admin')
      expect(retainedToken).toMatchObject({ memberId: member.id, generation: session.generation })
      expect(retainedGrant?.role).toBe('admin')
    } else {
      expect(retainedSession).toBeNull()
      expect(retainedToken).toBeNull()
      expect(retainedGrant).toBeNull()
      expect(await createOwnToken(db, issuer, 'Stale token mint', now)).toBeNull()
    }
  },
)

it('keeps already-admin credentials when submitting the same role again', async () => {
  const owner = await signIn('owner')
  const session = await browserSession('owner')
  const issuer = { id: owner.id, generation: session.generation }
  const now = Date.now()
  const token = await createOwnToken(db, issuer, 'Admin token', now)
  if (!token) throw new Error('Expected an admin token')
  await changeMember(localRuntime(db), owner.id, owner.id, 'role', 'admin', now)
  expect((await readSession(db, session.idHash, now))?.member.role).toBe('admin')
  expect(await useApiToken(db, token, now)).toMatchObject({
    memberId: owner.id,
    generation: session.generation,
  })
})

it('admits with semantic role and affiliation, and refuses external admins and bots', async () => {
  const owner = await signIn('owner')
  const pending = await signIn('pending')
  const now = Date.now()
  expect(
    await changeMember(localRuntime(db), owner.id, pending.id, 'admit', 'admin', now, 'pending', 'external'),
  ).toBe(false)
  expect(
    await changeMember(localRuntime(db), owner.id, pending.id, 'admit', 'member', now, 'pending', 'external'),
  ).toBe(true)
  expect(await activeMember(db, pending.id)).toMatchObject({ role: 'member', affiliation: 'external' })
  expect(await createInvite(localRuntime(db), owner.id, 'admin', 'external', now)).toBeNull()
  const invite = await createInvite(localRuntime(db), owner.id, 'member', 'external', now)
  if (!invite) throw new Error('Expected an invite for an external member')
  const inviteHash = await hashSecret(invite)
  expect((await listInvites(db, owner.id)).invites).toMatchObject([
    { id: inviteHash, role: 'member', affiliation: 'external' },
  ])
  const admitted = await signIn('guest', inviteHash, true)
  expect(admitted).toMatchObject({ role: 'member', affiliation: 'external', status: 'active' })
  expect(await storedRole(admitted.id)).toBe('viewer')
  expect((await signIn('another-guest', inviteHash)).status).toBe('pending')

  expect(await createBot(localRuntime(db), owner.id, 'Test bot', now)).toBe(true)
  const {
    members: [bot],
  } = await listMembers(db, owner.id, { kind: 'bot' })
  expect(bot).toMatchObject({ role: 'member', affiliation: 'internal' })
  if (!bot) throw new Error('Expected the new bot')
  expect(
    await changeMember(
      localRuntime(db),
      owner.id,
      bot.id,
      'affiliation',
      undefined,
      now,
      'active',
      'external',
    ),
  ).toBe(false)
  expect(await storedRole(bot.id)).toBe('publisher')
  const expected = { role: 'member', generation: 0 } as const
  expect(
    await createApiToken(localRuntime(db), await browserSession('pending'), bot.id, 'Denied', now, expected),
  ).toBeNull()
  const botToken = await createApiToken(
    localRuntime(db),
    await browserSession('owner'),
    bot.id,
    'Bot token',
    now,
    expected,
  )
  if (!botToken) throw new Error('Expected an admin-issued bot token')
  expect(await useApiToken(db, botToken.token, now)).toMatchObject({ memberId: bot.id })
})

it('does not reveal a sealed artefact flash to a different artefact or after the actor loses live access', async () => {
  const owner = await signIn('owner')
  const member = await signIn('manager', null, true)
  await db.prepare("UPDATE members SET role = 'viewer' WHERE id = ?").bind(member.id).run()
  const session = await browserSession('manager')
  const runtimeEnv = configuredEnv({ DB: db })
  const config = configuration(runtimeEnv)
  if (!config) throw new Error('Expected test configuration')
  const core: Runtime = { env: runtimeEnv, config }
  await db
    .prepare(`INSERT INTO artefacts
      (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, internal_access)
      VALUES ('artefact', 'sample', 'Sample', 'private', 1, ?, 1, 1, 'manager')`)
    .bind(owner.id)
    .run()
  const path = '/artefacts/sample'
  const notice = await putUiFlash(core, session, path, 'Title updated')
  expect(await takeUiFlash(core, session, notice, path, 'artefact')).toEqual({ message: 'Title updated' })
  const secret = crypto.randomUUID()
  const id = await putUiFlash(core, session, path, 'Share created', secret, 'artefact')
  expect(await takeUiFlash(core, session, id, path, 'replacement')).toBeNull()
  expect(await takeUiFlash(core, session, id, path)).toBeNull()
  await db.prepare("UPDATE artefacts SET internal_access = 'editor' WHERE id = 'artefact'").run()
  expect(await takeUiFlash(core, session, id, path, 'artefact')).toBeNull()
  await db.prepare("UPDATE artefacts SET internal_access = 'manager' WHERE id = 'artefact'").run()
  expect(await takeUiFlash(core, session, id, path, 'artefact')).toEqual({
    message: 'Share created',
    secret,
  })
  expect(await takeUiFlash(core, session, id, path, 'artefact')).toBeNull()

  const internalNotice = await putUiFlash(core, session, '/tokens', 'Token created', crypto.randomUUID())
  expect(
    await changeMember(
      localRuntime(db),
      owner.id,
      member.id,
      'affiliation',
      undefined,
      Date.now(),
      'active',
      'external',
    ),
  ).toBe(true)
  expect(await takeUiFlash(core, session, internalNotice, '/tokens')).toBeNull()
  const externalSession = await readSession(db, session.idHash, Date.now())
  if (!externalSession) throw new Error('Expected affiliation change to retain the session')
  expect(await takeUiFlash(core, externalSession, internalNotice, '/tokens')).toBeNull()
})
