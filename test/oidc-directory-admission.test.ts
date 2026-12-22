import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { upsertDirectoryMember } from '../src/core/directory-members'
import { createGroup, groupInvite } from './groups-helpers'
import { admin, Browser, location, provider, runtime, sessionCookie, setupStorage } from './http'
import { localRuntime } from './local-runtime'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB } = env as typeof env & { DB: D1Database }
const send = () =>
  runtime({ AUTH_PROVIDERS: JSON.stringify([{ ...provider, requireClaims: { active_member: true } }]) })

async function provision(
  subject: string,
  affiliation: 'internal' | 'external' = 'internal',
  status = 'active',
  source = 'team',
) {
  const result = await upsertDirectoryMember(
    localRuntime(DB),
    source,
    subject,
    { name: subject, affiliation, status: 'active' },
    Date.now(),
  )
  if (!('memberId' in result) || !result.memberId) throw new Error('Expected directory member')
  if (status === 'removed') {
    await upsertDirectoryMember(
      localRuntime(DB),
      source,
      subject,
      { name: subject, affiliation, status: 'removed' },
      Date.now(),
    )
  }
  return result.memberId
}

async function state(id: string) {
  return DB.prepare(`SELECT m.role, m.status, i.last_login_at FROM members m
    JOIN identities i ON i.member_id = m.id WHERE m.id = ?`)
    .bind(id)
    .first<{ role: string; status: string; last_login_at: number }>()
}

it('bootstraps a first verified OIDC login for a directory-provisioned internal identity', async () => {
  const id = await provision(admin)
  const browser = new Browser(send())
  expect((await mockProvider().login(browser, admin)).status).toBe(302)
  expect(await state(id)).toMatchObject({ role: 'admin', status: 'active' })
  expect((await state(id))?.last_login_at).toBeGreaterThan(0)
  expect(
    await DB.prepare("SELECT action FROM audit_log WHERE action = 'member.bootstrap'").first(),
  ).not.toBeNull()
})

it.each(['unverified', 'external', 'prior-login', 'prior-bootstrap', 'removed'] as const)(
  'does not promote a directory identity when %s',
  async (condition) => {
    const id = await provision(
      admin,
      condition === 'external' ? 'external' : 'internal',
      condition === 'removed' ? 'removed' : 'active',
    )
    if (condition === 'prior-login')
      await DB.prepare('UPDATE identities SET last_login_at = 1 WHERE member_id = ?').bind(id).run()
    if (condition === 'prior-bootstrap')
      await DB.prepare(
        "INSERT INTO audit_log (id, at, action, detail_json) VALUES (?, 1, 'member.bootstrap', '{}')",
      )
        .bind(crypto.randomUUID())
        .run()
    const browser = new Browser(send())
    const options = condition === 'unverified' ? { userinfo: { email_verified: false } } : undefined
    const response = await mockProvider().login(browser, admin, options)
    expect(response.status).toBe(condition === 'removed' ? 403 : 302)
    expect((await state(id))?.role).not.toBe('admin')
  },
)

it('requires a new sign-in after the directory activates a pending member', async () => {
  const handle = runtime({ AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]) })
  const idp = mockProvider()
  const browser = await idp.signedIn(handle, 'pending-user')
  expect(await browser.request('/').then((response) => response.text())).toContain('forge-panel--pending')
  expect(browser.cookie(sessionCookie)).toBeDefined()

  const result = await upsertDirectoryMember(
    localRuntime(DB),
    'team',
    'pending-user',
    { name: 'Pending user', affiliation: 'internal', status: 'active' },
    Date.now(),
  )
  expect(result).toMatchObject({ status: 'active', created: false })
  const stale = await browser.request('/')
  expect(stale.status).toBe(302)
  expect(location(stale).pathname).toBe('/login')

  expect((await idp.login(browser, 'pending-user')).status).toBe(302)
  expect((await browser.request('/artefacts')).status).toBe(200)
})

it('fences promotion and session creation when a login flow predates a generation change', async () => {
  const id = await provision(admin)
  const browser = new Browser(send())
  const idp = mockProvider()
  const flow = await idp.begin(browser)
  await DB.prepare('UPDATE members SET generation = generation + 1 WHERE id = ?').bind(id).run()
  expect((await browser.request(await idp.issue(flow, admin))).status).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await state(id)).toMatchObject({ role: 'publisher', last_login_at: 0 })
})

it('does not bootstrap a cutover identity whose last login was reset', async () => {
  const id = await provision('original', 'internal', 'active', 'other')
  await DB.prepare(`INSERT INTO identity_cutovers
    (source_provider, source_subject, target_provider, target_subject, member_id, approval_ref)
    VALUES ('other', 'original', 'team', ?, ?, 'approved')`)
    .bind(admin, id)
    .run()
  const browser = new Browser(send())
  expect((await mockProvider().login(browser, admin)).status).toBe(302)
  expect((await state(id))?.role).toBe('publisher')
})

it('does not promote a provisioned member while another active admin exists', async () => {
  const handle = send()
  const idp = mockProvider()
  await idp.signedIn(handle, admin)
  const id = await provision('candidate')
  const browser = new Browser(
    runtime({
      ADMIN_EMAILS: 'candidate@example.test',
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, requireClaims: { active_member: true } }]),
    }),
  )
  expect((await idp.login(browser, 'candidate')).status).toBe(302)
  expect((await state(id))?.role).toBe('publisher')
})

it('does not create a session or promote after a subject revocation during the flow', async () => {
  const id = await provision(admin)
  const browser = new Browser(send())
  const idp = mockProvider()
  const flow = await idp.begin(browser)
  await DB.prepare(`INSERT INTO identity_revocations (provider, jti, subject, received_at)
    VALUES ('team', ?, ?, ?)`)
    .bind(crypto.randomUUID(), admin, Date.now() + 1)
    .run()
  expect((await browser.request(await idp.issue(flow, admin))).status).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await state(id)).toMatchObject({ role: 'publisher', last_login_at: 0 })
})

it('does not consume a group invitation on the first login of an active provisioned member', async () => {
  const handle = send()
  const idp = mockProvider()
  const owner = await idp.signedIn(handle, admin)
  const group = await createGroup(owner, 'staff-invite', 'Staff invite', 'internal')
  const link = await groupInvite(owner, group)
  const id = await provision('directory-user')
  const browser = new Browser(handle)
  expect((await idp.acceptInvite(browser, link, 'directory-user')).status).toBe(302)
  expect(
    await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ?').bind(id).first(),
  ).toBeNull()
  expect(await DB.prepare('SELECT used_by FROM invites WHERE used_by = ?').bind(id).first()).toBeNull()
})
