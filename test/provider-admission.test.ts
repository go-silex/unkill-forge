import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import {
  createGroup,
  groupChange,
  groupInvite,
  identity,
  membersPath,
  page,
  revealInvite,
} from './groups-helpers'
import {
  admin,
  Browser,
  formValue,
  listedId,
  manage,
  provider,
  runtime,
  sessionCookie,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB } = env as typeof env & { DB: D1Database }
const googleIssuer = 'https://accounts.google.com'
const email = (subject: string) => `${subject}@example.com`
const domainRule = { domains: ['example.com'] }
const claimRule = { claim: 'workforce' }

function configuredProvider(options: {
  internal: typeof domainRule | typeof claimRule
  groupsClaim?: string
  autoJoin?: boolean
  accessRequests?: boolean
  issuer?: string
  hostedDomains?: string[]
  tokenAuthMethod?: 'client_secret_post'
  requireClaims?: Record<string, boolean>
}) {
  return runtime({
    ADMIN_EMAILS: email(admin),
    AUTH_PROVIDERS: JSON.stringify([{ ...provider, hostedDomains: undefined, ...options }]),
  })
}

function account(subject: string) {
  return DB.prepare(`SELECT role, status, affiliation FROM members
    JOIN identities ON member_id = members.id WHERE provider = ? AND subject = ?`)
    .bind('team', subject)
    .first()
}

const googleRules = {
  issuer: googleIssuer,
  tokenAuthMethod: 'client_secret_post',
  internal: domainRule,
  accessRequests: false,
} as const

it('uses Google hd, not the verified email domain, and still admits otherwise refused invitees', async () => {
  const send = configuredProvider(googleRules)
  const idp = mockProvider(googleRules.tokenAuthMethod, undefined, googleRules.issuer)
  const owner = await idp.signedIn(send, admin, identity(admin))
  await idp.signedIn(send, 'workspace', {
    token: { hd: 'example.com', email: undefined },
    userinfo: { hd: undefined, email: undefined },
  })
  expect(await account('workspace')).toEqual({ role: 'publisher', status: 'active', affiliation: 'internal' })

  const guest = new Browser(send)
  const noHostedDomain = {
    token: { hd: undefined, email: email('guest') },
    userinfo: { hd: 'example.com', email: email('guest') },
  }
  expect((await idp.login(guest, 'guest', noHostedDomain)).status).toBe(403)
  expect(guest.cookie(sessionCookie)).toBeUndefined()
  expect(await account('guest')).toBeNull()

  const link = await revealInvite(
    owner,
    await owner.post(membersPath, { action: 'create-invite', role: 'member', affiliation: 'external' }),
    membersPath,
  )
  expect((await idp.acceptInvite(guest, link, 'guest', noHostedDomain)).status).toBe(302)
  expect(await account('guest')).toEqual({ role: 'viewer', status: 'active', affiliation: 'external' })
})

it('enforces Google hostedDomains before admission even with a usable invitation', async () => {
  const send = configuredProvider({ ...googleRules, hostedDomains: ['example.com'] })
  const idp = mockProvider(googleRules.tokenAuthMethod, undefined, googleRules.issuer)
  const owner = await idp.signedIn(send, admin, identity(admin))
  const link = await revealInvite(
    owner,
    await owner.post(membersPath, { action: 'create-invite', role: 'member', affiliation: 'external' }),
    membersPath,
  )
  const browser = new Browser(send)
  const subject = 'outside-workspace'
  const outside = { ...identity(subject), token: { email: email(subject), hd: undefined } }
  expect((await idp.acceptInvite(browser, link, subject, outside)).status).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await account(subject)).toBeNull()

  expect((await idp.acceptInvite(browser, link, subject, identity(subject))).status).toBe(302)
  expect(await account(subject)).toEqual({ role: 'publisher', status: 'active', affiliation: 'internal' })
})

it('uses a verified email domain for non-Google providers and never uses their hd', async () => {
  const send = configuredProvider({ internal: domainRule, requireClaims: { active_member: true } })
  const idp = mockProvider()
  await idp.signedIn(send, 'company', { userinfo: { email: email('company') } })
  expect(await account('company')).toMatchObject({ status: 'active', affiliation: 'internal' })

  await idp.signedIn(send, 'unverified', {
    token: { hd: 'example.com', email: email('unverified') },
    userinfo: { hd: 'example.com', email: email('unverified'), email_verified: false },
  })
  expect(await account('unverified')).toMatchObject({ status: 'pending' })
})

it('preserves a closed pending request and reapplies declared affiliation and groups after manual approval', async () => {
  const options = { internal: claimRule, groupsClaim: 'teams', autoJoin: false }
  const open = configuredProvider(options)
  const closed = configuredProvider({ ...options, accessRequests: false })
  const idp = mockProvider()
  const owner = await idp.signedIn(closed, admin, identity(admin))
  const ownerId = await DB.prepare('SELECT member_id FROM identities WHERE provider = ? AND subject = ?')
    .bind('team', admin)
    .first<string>('member_id')
  if (!ownerId) throw new Error('Expected the bootstrapped admin')
  const groupId = crypto.randomUUID()
  await DB.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)
    VALUES (?, 'partners', 'Partners', 'external', 'team', ?, ?)`)
    .bind(groupId, ownerId, Date.now())
    .run()
  const joinedGroup = DB.prepare('SELECT member_id FROM group_members WHERE group_id = ?').bind(groupId)
  const subject = 'pending-partner'
  const claims = { userinfo: { email: email(subject), workforce: false, teams: ['partners'] } }

  await idp.signedIn(open, subject, claims)
  const pending = { status: 'pending', affiliation: 'external' }
  expect(await account(subject)).toMatchObject(pending)
  expect(await joinedGroup.first()).toBeNull()
  const html = await page(owner, membersPath)
  const row = Array.from(html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs), (match) => match[1] ?? '').find((entry) =>
    entry.includes(email(subject)),
  )
  if (!row) throw new Error('Pending request was not listed')
  expect(row).toMatch(/<select name="affiliation">.*?<option value="external" selected\b/s)
  const id = formValue(row, 'id')

  const retry = new Browser(closed)
  expect((await idp.login(retry, subject, claims)).status).toBe(403)
  expect(retry.cookie(sessionCookie)).toBeUndefined()
  expect(await account(subject)).toMatchObject(pending)

  const approved = await owner.post(membersPath, {
    action: 'admit',
    id,
    role: 'member',
    affiliation: 'internal',
  })
  expect(approved.status).toBe(303)
  expect(await account(subject)).toMatchObject({ status: 'active', affiliation: 'internal' })
  expect(await joinedGroup.first()).toBeNull()

  expect((await idp.login(retry, subject, claims)).status).toBe(302)
  expect(await account(subject)).toMatchObject({ status: 'active', affiliation: 'external' })
  expect(await joinedGroup.first()).toEqual({ member_id: id })
})

it('lets the UserInfo affiliation win over an admin invite and drops its incompatible groups', async () => {
  const send = configuredProvider({ internal: claimRule, accessRequests: false })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, identity(admin))
  const group = await createGroup(owner, 'guests', 'Guests', 'external')
  const fields = new URLSearchParams({
    action: 'create-invite',
    role: 'member',
    affiliation: 'external',
    groupId: group.groupId,
  })
  const issued = await owner.request(membersPath, {
    method: 'POST',
    headers: { origin: manage },
    body: fields,
  })
  const link = await revealInvite(owner, issued, membersPath)
  const claims = { token: { workforce: false }, userinfo: { workforce: true } }
  expect((await idp.acceptInvite(new Browser(send), link, 'employee', claims)).status).toBe(302)
  expect(await account('employee')).toEqual({ role: 'publisher', status: 'active', affiliation: 'internal' })
  const membership = await DB.prepare('SELECT member_id FROM group_members WHERE group_id = ?')
    .bind(group.groupId)
    .first()
  expect(membership).toBeNull()
  expect((await new Browser(send).request(link)).status).toBe(404)
})

it('skips a group-manager invite with the wrong affiliation and leaves it usable', async () => {
  const send = configuredProvider({ internal: claimRule, accessRequests: false })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, identity(admin))
  const group = await createGroup(owner, 'partners', 'Partners')
  const manager = await idp.signedIn(send, 'partner-manager', {
    userinfo: { email: email('partner-manager'), workforce: false },
  })
  const managerId = await listedId(owner, membersPath, email('partner-manager'))
  await groupChange(owner, group, 'add-manager', { memberId: managerId })
  const link = await groupInvite(manager, group)

  const colleague = await idp.acceptInvite(new Browser(send), link, 'internal-colleague', {
    userinfo: { workforce: true },
  })
  expect(colleague.status).toBe(302)
  expect(await account('internal-colleague')).toMatchObject({ status: 'active', affiliation: 'internal' })
  const partner = await idp.acceptInvite(new Browser(send), link, 'partner', {
    userinfo: { email: email('partner'), workforce: false },
  })
  expect(partner.status).toBe(302)
  const partnerId = await listedId(owner, membersPath, email('partner'))
  const members = await DB.prepare('SELECT member_id FROM group_members WHERE group_id = ?')
    .bind(group.groupId)
    .all()
  expect(members.results).toEqual([{ member_id: partnerId }])
})

it('refuses external bootstrap and admin invitation without recording an admin or consuming the link', async () => {
  const send = configuredProvider({ internal: claimRule, autoJoin: false, accessRequests: false })
  const idp = mockProvider()
  const externalOwner = { ...identity(admin), userinfo: { ...identity(admin).userinfo, workforce: false } }
  expect((await idp.login(new Browser(send), admin, externalOwner)).status).toBe(403)
  expect(await account(admin)).toBeNull()
  const owner = await idp.signedIn(send, admin, identity(admin))
  expect(await account(admin)).toEqual({ role: 'admin', status: 'active', affiliation: 'internal' })

  const link = await revealInvite(
    owner,
    await owner.post(membersPath, { action: 'create-invite', role: 'admin', affiliation: 'internal' }),
    membersPath,
  )
  const invitee = new Browser(send)
  const refused = await idp.acceptInvite(invitee, link, 'backup-admin', { userinfo: { workforce: false } })
  expect(refused.status).toBe(403)
  expect(invitee.cookie(sessionCookie)).toBeUndefined()
  expect(await account('backup-admin')).toBeNull()
  const accepted = await idp.acceptInvite(invitee, link, 'backup-admin', { userinfo: { workforce: true } })
  expect(accepted.status).toBe(302)
  expect(await account('backup-admin')).toEqual({ role: 'admin', status: 'active', affiliation: 'internal' })
})

it('names autoJoin as the replacement when legacy provider configuration prevents startup', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const send = runtime({
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: undefined, autoJoinRole: 'viewer' }]),
    })
    expect((await send('/login')).status).toBe(503)
    expect(error.mock.calls.flat(2).join(' ')).toMatch(/\bautoJoin\b/)
  } finally {
    error.mockRestore()
  }
})
