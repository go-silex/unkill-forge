import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { type Role, readSession } from '../src/core'
import { changeBot, changeBotRole, createApiToken, createBot, useApiToken } from '../src/core/admin'
import { admin, type Browser, flashNavigation, listedId, location, runtime, setupStorage } from './http'
import { localRuntime } from './local-runtime'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const members = '/admin/members'
type Change = { action: 'remove'; expect?: 'active' } | { action: 'role'; role: Role }
const stepDowns: Change[] = [{ action: 'remove' }, { action: 'role', role: 'member' }]

const change = (browser: Browser, id: string, step: Change) => browser.post(members, { ...step, id })

async function flashOf(browser: Browser, response: Response) {
  expect(response.status).toBe(303)
  const page = await browser.request(location(response), { headers: flashNavigation })
  expect(page.status).toBe(200)
  return page.text()
}

async function activeAdmins() {
  const { results } = await db
    .prepare("SELECT id FROM members WHERE status = 'active' AND role = 'admin' ORDER BY id")
    .all<{ id: string }>()
  return results.map(({ id }) => id)
}

async function snapshot() {
  const [rows, sessions, tokens, audit] = await db.batch([
    db.prepare('SELECT id, status, role, removed_at, generation FROM members ORDER BY id'),
    db.prepare('SELECT id_hash, revoked_at FROM sessions ORDER BY id_hash'),
    db.prepare('SELECT id, revoked_at FROM api_tokens ORDER BY id'),
    db.prepare('SELECT id, action FROM audit_log ORDER BY id'),
  ])
  return [rows.results, sessions.results, tokens.results, audit.results]
}

async function soleAdmin() {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const [ownerId] = await activeAdmins()
  if (!ownerId) throw new Error('Expected the bootstrap admin')
  const idHash = await db
    .prepare('SELECT id_hash FROM sessions WHERE member_id = ?')
    .bind(ownerId)
    .first<string>('id_hash')
  if (!idHash) throw new Error('Expected an admin session')
  const session = await readSession(db, idHash, Date.now())
  if (!session) throw new Error('Expected a live admin session')
  return { send, idp, owner, ownerId, session }
}

async function twoAdmins() {
  const { send, idp, owner, ownerId } = await soleAdmin()
  await idp.signedIn(send, 'deputy')
  const deputyId = await listedId(owner, members, 'deputy@example.test')
  const promoted = await flashOf(owner, await change(owner, deputyId, { action: 'role', role: 'admin' }))
  expect(promoted).toContain('Role changed.')
  expect(await activeAdmins()).toEqual([ownerId, deputyId].sort())
  const deputy = await idp.signedIn(send, 'deputy')
  return { owner, ownerId, deputy, deputyId }
}

it('refuses to remove or demote the last active admin without changing members, credentials or audit', async () => {
  const { owner, ownerId } = await soleAdmin()
  expect((await owner.post('/tokens', { action: 'create', name: 'Owner token' })).status).toBe(303)
  const before = await snapshot()
  for (const step of [...stepDowns, { action: 'remove', expect: 'active' } as const]) {
    expect(await flashOf(owner, await change(owner, ownerId, step))).toContain('Member action not allowed')
    expect(await snapshot()).toEqual(before)
  }
  expect((await owner.request(members)).status).toBe(200)
})

it.each(stepDowns)('refuses %o to the last human admin even when a bot is an admin', async (step) => {
  const { owner, ownerId, session } = await soleAdmin()
  expect(await createBot(localRuntime(db), ownerId, 'Automation', Date.now())).toBe(true)
  const bot = await db
    .prepare("SELECT id FROM members WHERE kind = 'bot' AND name = ?")
    .bind('Automation')
    .first<{ id: string }>()
  if (!bot) throw new Error('Expected the bot')
  expect(await changeBotRole(localRuntime(db), session, bot.id, 'admin', Date.now())).toBe(true)
  const before = await snapshot()
  expect(await flashOf(owner, await change(owner, ownerId, step))).toContain('Member action not allowed')
  expect(await snapshot()).toEqual(before)
  expect((await owner.request(members)).status).toBe(200)
})

it.each(stepDowns)('keeps a human admin when bot promotion races with %o', async (step) => {
  const { owner, ownerId, session } = await soleAdmin()
  expect(await createBot(localRuntime(db), ownerId, 'Automation', Date.now())).toBe(true)
  const bot = await db
    .prepare("SELECT id FROM members WHERE kind = 'bot' AND name = ?")
    .bind('Automation')
    .first<{ id: string }>()
  if (!bot) throw new Error('Expected the bot')
  const [promoted, response] = await Promise.all([
    changeBotRole(localRuntime(db), session, bot.id, 'admin', Date.now()),
    change(owner, ownerId, step),
  ])
  expect(promoted).toBe(true)
  expect(await flashOf(owner, response)).toContain('Member action not allowed')
  expect(await activeAdmins()).toContain(ownerId)
})

it('revokes bot credentials on both role changes and removal, but not on refused changes', async () => {
  const { ownerId, session } = await soleAdmin()
  const now = Date.now()
  expect(await createBot(localRuntime(db), ownerId, 'Automation', now)).toBe(true)
  const bot = await db
    .prepare("SELECT id FROM members WHERE kind = 'bot' AND name = ?")
    .bind('Automation')
    .first<{ id: string }>()
  if (!bot) throw new Error('Expected the bot')
  const issue = async () => {
    const target = await db
      .prepare(
        "SELECT CASE WHEN role = 'admin' THEN 'admin' ELSE 'member' END AS role, generation FROM members WHERE id = ?",
      )
      .bind(bot.id)
      .first<{ role: Role; generation: number }>()
    if (!target) throw new Error('Expected the bot')
    const credential = await createApiToken(
      localRuntime(db),
      session,
      bot.id,
      'Automation token',
      now,
      target,
    )
    if (!credential) throw new Error('Expected a token')
    return credential.token
  }

  const memberToken = await issue()
  const before = await snapshot()
  expect(await changeBotRole(localRuntime(db), session, bot.id, 'member', now)).toBe(false)
  expect(
    await changeBotRole(
      localRuntime(db),
      { ...session, member: { ...session.member, id: bot.id } },
      bot.id,
      'admin',
      now,
    ),
  ).toBe(false)
  expect(await snapshot()).toEqual(before)
  expect(await changeBotRole(localRuntime(db), session, bot.id, 'admin', now)).toBe(true)
  expect(await useApiToken(db, memberToken, now)).toBeNull()

  const adminToken = await issue()
  expect(await changeBotRole(localRuntime(db), session, bot.id, 'member', now)).toBe(true)
  expect(await useApiToken(db, adminToken, now)).toBeNull()

  expect(await changeBotRole(localRuntime(db), session, bot.id, 'admin', now)).toBe(true)
  const removedToken = await issue()
  expect(await changeBot(localRuntime(db), session, bot.id, 'remove', now, 'active')).toBe(true)
  expect(await useApiToken(db, removedToken, now)).toBeNull()
  expect(await changeBot(localRuntime(db), session, bot.id, 'reinstate', now)).toBe(true)
  const restored = await db
    .prepare('SELECT role FROM members WHERE id = ?')
    .bind(bot.id)
    .first<{ role: string }>()
  expect(restored?.role).toBe('publisher')
})

it.each(['member', 'admin'] as const)(
  'refuses changes to a %s bot from invalid admin sessions without writes',
  async (botRole) => {
    const { send, idp, ownerId, session } = await soleAdmin()
    await idp.signedIn(send, admin)
    const now = Date.now()
    expect(await createBot(localRuntime(db), ownerId, 'Automation', now)).toBe(true)
    const bot = await db.prepare("SELECT id FROM members WHERE kind = 'bot'").first<{ id: string }>()
    if (!bot) throw new Error('Expected the bot')
    if (botRole === 'admin') {
      await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(bot.id).run()
    }
    const target = await db
      .prepare('SELECT generation FROM members WHERE id = ?')
      .bind(bot.id)
      .first<{ generation: number }>()
    if (!target) throw new Error('Expected the bot generation')
    for (const invalid of [
      'revoked',
      'expired',
      'generation',
      'actor generation',
      'wrong hash',
      'wrong member',
      'session member',
    ] as const) {
      await db
        .prepare(
          'UPDATE sessions SET revoked_at = NULL, expires_at = ?, generation = ?, member_id = ? WHERE id_hash = ?',
        )
        .bind(now + 60_000, session.generation, ownerId, session.idHash)
        .run()
      if (invalid === 'revoked') {
        await db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ?')
          .bind(now, session.idHash)
          .run()
      } else if (invalid === 'expired') {
        await db
          .prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?')
          .bind(now, session.idHash)
          .run()
      } else if (invalid === 'generation') {
        await db
          .prepare('UPDATE sessions SET generation = generation + 1 WHERE id_hash = ?')
          .bind(session.idHash)
          .run()
      } else if (invalid === 'session member') {
        await db
          .prepare('UPDATE sessions SET member_id = ? WHERE id_hash = ?')
          .bind(bot.id, session.idHash)
          .run()
      }
      const actor =
        invalid === 'wrong hash'
          ? { ...session, idHash: crypto.randomUUID() }
          : invalid === 'actor generation'
            ? { ...session, generation: session.generation + 1 }
            : invalid === 'wrong member'
              ? { ...session, member: { ...session.member, id: bot.id } }
              : session
      const before = await snapshot()
      expect(
        await changeBotRole(localRuntime(db), actor, bot.id, botRole === 'admin' ? 'member' : 'admin', now),
      ).toBe(false)
      expect(await changeBot(localRuntime(db), actor, bot.id, 'remove', now, 'active')).toBe(false)
      const expected = { role: botRole, generation: target.generation }
      expect(await createApiToken(localRuntime(db), actor, bot.id, 'Denied', now, expected)).toBeNull()
      expect(await snapshot()).toEqual(before)
    }
  },
)

it.each(stepDowns)('applies %o to an admin while another active admin remains', async (step) => {
  const { owner, ownerId, deputyId } = await twoAdmins()
  await change(owner, deputyId, step)
  expect(await activeAdmins()).toEqual([ownerId])
  // The remaining admin is now the last one.
  const before = await snapshot()
  expect(await flashOf(owner, await change(owner, ownerId, step))).toContain('Member action not allowed')
  expect(await snapshot()).toEqual(before)
})

it.each(stepDowns)('applies %o to the acting admin while another active admin remains', async (step) => {
  const { owner, ownerId, deputyId } = await twoAdmins()
  expect((await change(owner, ownerId, step)).status).toBe(303)
  expect(await activeAdmins()).toEqual([deputyId])
})

it.each(stepDowns)('keeps one active admin when two admins apply %o to themselves at once', async (step) => {
  const { owner, ownerId, deputy, deputyId } = await twoAdmins()
  const before = await snapshot()
  const responses = await Promise.all([change(owner, ownerId, step), change(deputy, deputyId, step)])
  expect(responses.map(({ status }) => status)).toEqual([303, 303])
  expect(await activeAdmins()).toHaveLength(1)
  const [, , , audit] = await snapshot()
  expect(audit).toHaveLength((before[3]?.length ?? 0) + 1)
})

it.each(stepDowns)('keeps one active admin when two admins apply %o to each other at once', async (step) => {
  const { owner, ownerId, deputy, deputyId } = await twoAdmins()
  await Promise.all([change(owner, deputyId, step), change(deputy, ownerId, step)])
  expect(await activeAdmins()).toHaveLength(1)
})
