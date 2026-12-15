import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { membersPath, revealInvite } from './groups-helpers'
import {
  Browser,
  listedId,
  location,
  navigation,
  oidcTestSecret,
  provider,
  runtime,
  sessionCookie,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB } = env as typeof env & { DB: D1Database }
const nominees = [
  { id: 'team', subject: 'alice' },
  { id: 'backup', subject: 'bob' },
] as const

function nominatedProviders() {
  return nominees.map(({ id, subject }) => ({
    ...provider,
    id,
    bootstrapAdmin: true,
    autoJoin: false,
    accessRequests: false,
    internal: { claim: 'workforce' },
    requireClaims: { sub: subject, email: `${subject}@example.test`, email_verified: true },
  }))
}

function configured() {
  return runtime({
    ADMIN_EMAILS: '',
    AUTH_PROVIDERS: JSON.stringify(nominatedProviders()),
    AUTH_BACKUP_CLIENT_SECRET: oidcTestSecret,
  })
}

async function bootstrapAudits() {
  return (
    await DB.prepare(`SELECT a.member_id, a.detail_json, i.provider, i.subject
    FROM audit_log a JOIN identities i ON i.member_id = a.member_id
    WHERE a.action = 'member.bootstrap.oidc' ORDER BY i.provider`).all<{
      member_id: string
      detail_json: string
      provider: string
      subject: string
    }>()
  ).results
}

async function account(providerId: string, subject: string) {
  return DB.prepare(`SELECT m.id, m.role, m.status, m.affiliation FROM members m
    JOIN identities i ON i.member_id = m.id WHERE i.provider = ? AND i.subject = ?`)
    .bind(providerId, subject)
    .first<{ id: string; role: string; status: string; affiliation: string }>()
}

it.each([[nominees], [[...nominees].reverse()]])(
  'admits distinct nominated admins in either order: %o',
  async (order) => {
    const send = configured()
    const idp = mockProvider()
    for (const { id, subject } of order) {
      const browser = await idp.signedIn(send, subject, { userinfo: { workforce: true } }, id)
      expect((await browser.request(membersPath)).status).toBe(200)
      expect(await (await browser.request('/artefacts')).text()).toContain('Admin · Internal')
      expect(await account(id, subject)).toMatchObject({
        role: 'admin',
        status: 'active',
        affiliation: 'internal',
      })
    }
    const audits = await bootstrapAudits()
    expect(audits.map(({ provider: id, subject }) => [id, subject])).toEqual([
      ['backup', 'bob'],
      ['team', 'alice'],
    ])
    expect(new Set(audits.map(({ member_id }) => member_id)).size).toBe(2)
    for (const row of audits) expect(JSON.parse(row.detail_json)).toMatchObject({ provider: row.provider })
    expect(
      await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'member.bootstrap'").first('n'),
    ).toBe(0)
  },
)

it('concurrently admits both nominees and records only one bootstrap for repeated identity', async () => {
  const send = configured()
  const idp = mockProvider()
  const attempts = [nominees[0], nominees[0], nominees[1]]
  const browsers = attempts.map(() => new Browser(send))
  const callbacks = await Promise.all(
    attempts.map(async ({ id, subject }, index) => {
      const authorize = await idp.begin(browsers[index], id)
      return idp.issue(authorize, subject, { userinfo: { workforce: true } })
    }),
  )
  const results = await Promise.all(browsers.map((browser, index) => browser.request(callbacks[index])))
  expect(results[2].status).toBe(302)
  expect(results.slice(0, 2).some((response) => response.status === 302)).toBe(true)
  for (const [index, response] of results.entries()) {
    // A later validated flow can fence an earlier one for the same identity.
    expect([302, 401]).toContain(response.status)
    if (response.status === 302) expect((await browsers[index].request(membersPath)).status).toBe(200)
  }
  const audits = await bootstrapAudits()
  expect(audits.map(({ provider: id, subject }) => [id, subject])).toEqual([
    ['backup', 'bob'],
    ['team', 'alice'],
  ])
  expect(new Set(audits.map(({ member_id }) => member_id)).size).toBe(2)
})

it.each([
  ['crossed subject', 'bob', {}],
  ['crossed token email', 'alice', { token: { email: 'bob@example.test' } }],
  ['crossed UserInfo email', 'alice', { userinfo: { email: 'bob@example.test' } }],
  ['missing token verification', 'alice', { token: { email_verified: undefined } }],
  ['false token verification', 'alice', { token: { email_verified: false } }],
  ['missing UserInfo verification', 'alice', { userinfo: { email_verified: undefined } }],
  ['false UserInfo verification', 'alice', { userinfo: { email_verified: false } }],
  ['different UserInfo subject', 'alice', { userinfo: { sub: 'bob' } }],
] as const)('rejects %s, including through an invitation', async (_label, subject, options) => {
  const send = configured()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, 'bob', { userinfo: { workforce: true } }, 'backup')
  const link = await revealInvite(
    owner,
    await owner.post(membersPath, {
      action: 'create-invite',
      role: 'admin',
      affiliation: 'internal',
    }),
    membersPath,
  )
  const browser = new Browser(send)
  const claims = {
    ...options,
    userinfo: { workforce: true, ...('userinfo' in options ? options.userinfo : {}) },
  }
  expect((await idp.acceptInvite(browser, link, subject, claims)).status).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await account('team', subject)).toBeNull()
  expect((await bootstrapAudits()).map(({ subject: value }) => value)).toEqual(['bob'])
  expect((await new Browser(send).request(link)).status).toBe(303)
})

it('refuses external affiliation even with an invitation, and ignores a valid invitation for a nominee', async () => {
  const send = configured()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, 'bob', { userinfo: { workforce: true } }, 'backup')
  const link = await revealInvite(
    owner,
    await owner.post(membersPath, {
      action: 'create-invite',
      role: 'member',
      affiliation: 'external',
    }),
    membersPath,
  )
  const rejected = new Browser(send)
  expect((await idp.acceptInvite(rejected, link, 'alice', { userinfo: { workforce: false } })).status).toBe(
    403,
  )
  expect(rejected.cookie(sessionCookie)).toBeUndefined()
  expect(await account('team', 'alice')).toBeNull()
  const accepted = new Browser(send)
  expect((await idp.acceptInvite(accepted, link, 'alice', { userinfo: { workforce: true } })).status).toBe(
    302,
  )
  expect((await accepted.request(membersPath)).status).toBe(200)
  expect(await account('team', 'alice')).toMatchObject({
    role: 'admin',
    affiliation: 'internal',
    status: 'active',
  })
  expect((await new Browser(send).request(link)).status).toBe(303)
  expect(
    await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'invite.consume'").first('n'),
  ).toBe(0)
  expect(await bootstrapAudits()).toHaveLength(2)
})

it('does not promote an existing member when the route becomes nominative', async () => {
  const ordinary = runtime({
    ADMIN_EMAILS: '',
    AUTH_PROVIDERS: JSON.stringify([{ ...provider, internal: { claim: 'workforce' } }]),
  })
  const idp = mockProvider()
  const original = await idp.signedIn(ordinary, 'alice', { userinfo: { workforce: true } })
  expect((await original.request(membersPath)).status).toBe(403)
  const before = await account('team', 'alice')
  expect(before).toMatchObject({ role: 'publisher', status: 'active', affiliation: 'internal' })

  const nominated = await idp.signedIn(configured(), 'alice', { userinfo: { workforce: true } })
  expect((await nominated.request(membersPath)).status).toBe(403)
  expect(await account('team', 'alice')).toEqual(before)
  expect(await bootstrapAudits()).toEqual([])
})

it('does not re-promote a demoted nominee or recreate a removed one', async () => {
  const send = configured()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, 'alice', { userinfo: { workforce: true } })
  await idp.signedIn(send, 'bob', { userinfo: { workforce: true } }, 'backup')
  const id = await listedId(owner, membersPath, 'bob@example.test')
  expect((await owner.post(membersPath, { action: 'role', id, role: 'member' })).status).toBe(303)
  const demoted = await idp.signedIn(send, 'bob', { userinfo: { workforce: true } }, 'backup')
  expect((await demoted.request(membersPath)).status).toBe(403)
  expect(await account('backup', 'bob')).toMatchObject({ id, role: 'publisher', status: 'active' })
  expect((await owner.post(membersPath, { action: 'remove', id })).status).toBe(303)
  const retry = new Browser(send)
  expect((await idp.login(retry, 'bob', { userinfo: { workforce: true } }, 'backup')).status).toBe(403)
  expect(retry.cookie(sessionCookie)).toBeUndefined()
  expect(await account('backup', 'bob')).toMatchObject({ id, status: 'removed' })
  expect(await bootstrapAudits()).toHaveLength(2)
})

it('does not recreate a retired nominee after an identity cutover', async () => {
  const send = configured()
  const idp = mockProvider()
  await idp.signedIn(send, 'alice', { userinfo: { workforce: true } })
  const id = (await account('team', 'alice'))?.id
  expect(id).toBeDefined()
  await DB.prepare(`INSERT INTO identity_cutovers
    (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
    VALUES (?, 'team', 'alice', 'migrated', 'new-alice', 'synthetic-approval')`)
    .bind(id)
    .run()
  const retry = new Browser(send)
  expect((await idp.login(retry, 'alice', { userinfo: { workforce: true } })).status).toBe(403)
  expect(retry.cookie(sessionCookie)).toBeUndefined()
  expect(await account('team', 'alice')).toBeNull()
  expect(await account('migrated', 'new-alice')).toMatchObject({ id, role: 'admin', status: 'active' })
  expect(
    await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'member.bootstrap.oidc'").first('n'),
  ).toBe(1)
})

it('fences a nominated sign-in when back-channel logout arrives during the open flow', async () => {
  const send = configured()
  const idp = mockProvider()
  const browser = new Browser(send)
  const callback = await idp.issue(await idp.begin(browser, 'backup'), 'bob', {
    userinfo: { workforce: true },
  })
  const logout = await idp.backchannel(send, 'logout-open-flow', { sub: 'bob' })
  expect(logout.status).toBe(200)
  expect((await browser.request(callback)).status).toBe(403)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await account('backup', 'bob')).toBeNull()
  expect(await bootstrapAudits()).toEqual([])
})

it('revokes a backup nominee session by SID through team and rejects replay through backup', async () => {
  const send = configured()
  const idp = mockProvider()
  const alice = await idp.signedIn(send, 'alice', { sid: 'alice-session', userinfo: { workforce: true } })
  const bob = await idp.signedIn(send, 'bob', { sid: 'bob-session', userinfo: { workforce: true } }, 'backup')
  const token = await idp.logoutToken('shared-registration-logout', { sid: 'bob-session' })

  expect((await idp.sendLogout(send, token)).status).toBe(200)
  expect(location(await bob.request('/', { headers: navigation })).pathname).toBe('/login')
  expect((await alice.request(membersPath)).status).toBe(200)
  expect((await idp.sendLogout(send, token, 'backup')).status).toBe(400)
  expect((await alice.request(membersPath)).status).toBe(200)
})
