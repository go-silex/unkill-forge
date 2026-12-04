import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { hashSecret, randomSecret } from '../src/core'
import { groupFixture, identity, inviteCallback, page } from './groups-helpers'
import { admin, Browser, listedId, manage, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }

it('accepts named-column member and invite writes from the previous Worker after the group migration', async () => {
  const { send, idp, owner } = await groupFixture()
  const ownerId = await db
    .prepare('SELECT id FROM members WHERE email = ?')
    .bind(identity(admin).userinfo.email)
    .first<string>('id')
  if (!ownerId) throw new Error('Expected the bootstrapped admin')
  const at = Date.now()
  const oldMember = 'previous-worker-member'
  const email = identity(oldMember).userinfo.email
  const token = randomSecret()
  await db.batch([
    db
      .prepare(`INSERT INTO members (id, kind, name, email, role, status, created_at)
      VALUES (?, 'human', ?, ?, 'publisher', 'active', ?)`)
      .bind(oldMember, oldMember, email, at),
    db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
      VALUES ('team', ?, ?, ?, 1, ?)`)
      .bind(oldMember, oldMember, email, at),
    db
      .prepare(`INSERT INTO invites (token_hash, role, affiliation, created_by, created_at, expires_at)
      VALUES (?, 'publisher', 'internal', ?, ?, ?)`)
      .bind(await hashSecret(token), ownerId, at, at + 60_000),
  ])

  const legacySession = await idp.signedIn(send, oldMember, identity(oldMember))
  expect(await page(legacySession, '/artefacts')).toContain('Member · Internal')
  expect(await listedId(owner, '/admin/members', email)).toBe(oldMember)

  const invitee = new Browser(send)
  const link = `${manage}/invite/${token}`
  const callback = await inviteCallback(invitee, idp, link, 'previous-worker-invitee')
  expect((await invitee.request(callback)).status).toBe(302)
  expect(await page(invitee, '/artefacts')).toContain('Member · Internal')
  expect((await send(link)).status).toBe(404)
})
