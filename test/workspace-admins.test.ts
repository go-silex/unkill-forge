import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { membersPath, revealInvite } from './groups-helpers'
import {
  Browser,
  listedId,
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
const issuer = 'https://accounts.google.com'
const nominees = [
  { email: 'alice@north.example', hd: 'north.example', subject: 'alice-sub' },
  { email: 'bob@north.example', hd: 'north.example', subject: 'bob-sub' },
  { email: 'carol@south.example', hd: 'south.example', subject: 'carol-sub' },
] as const
const pairs = nominees.map(({ email, hd }) => ({ email, hd }))
const google = {
  ...provider,
  id: 'google',
  issuer,
  tokenAuthMethod: 'client_secret_post',
  autoJoin: false,
  accessRequests: false,
  requireClaims: {},
  hostedDomains: undefined,
  workspaceAdmins: pairs,
}

function configured(workspaceAdmins = pairs, autoJoin = false) {
  return runtime({
    ADMIN_EMAILS: '',
    AUTH_GOOGLE_CLIENT_SECRET: oidcTestSecret,
    AUTH_PROVIDERS: JSON.stringify([{ ...google, autoJoin, workspaceAdmins }]),
  })
}

function identity(pair: { email: string; hd: string }) {
  return { token: { ...pair, email_verified: true }, userinfo: { ...pair, email_verified: true } }
}

async function pins() {
  return (
    await DB.prepare(
      'SELECT email, hd, provider, subject, member_id FROM workspace_admin_pins ORDER BY email',
    ).all<{ email: string; hd: string; provider: string; subject: string; member_id: string }>()
  ).results
}

async function audits() {
  return (
    await DB.prepare(
      "SELECT member_id FROM audit_log WHERE action = 'member.bootstrap.google_workspace'",
    ).all<{ member_id: string }>()
  ).results
}

async function account(subject: string, providerId = 'google') {
  return DB.prepare(`SELECT m.id, m.role, m.status, m.affiliation FROM members m
    JOIN identities i ON i.member_id = m.id WHERE i.provider = ? AND i.subject = ?`)
    .bind(providerId, subject)
    .first<{ id: string; role: string; status: string; affiliation: string }>()
}

const permutations = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
]

it.each(permutations)('admits all nominees in first-login order %i, %i, %i', async (first, second, third) => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  for (const index of [first, second, third]) {
    const nominee = nominees[index]
    const browser = await idp.signedIn(send, nominee.subject, identity(nominee), 'google')
    expect((await browser.request(membersPath)).status).toBe(200)
    expect(await account(nominee.subject)).toMatchObject({
      role: 'admin',
      affiliation: 'internal',
      status: 'active',
    })
  }
  const rows = await pins()
  expect(rows.map(({ email, hd, provider: id, subject }) => ({ email, hd, provider: id, subject }))).toEqual(
    nominees.map(({ email, hd, subject }) => ({ email, hd, provider: 'google', subject })),
  )
  expect(new Set(rows.map((row) => row.member_id)).size).toBe(3)
  expect((await audits()).map((row) => row.member_id).sort()).toEqual(rows.map((row) => row.member_id).sort())
})

it('pins one subject per address under concurrent same-subject, competing, and independent logins', async () => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const attempts = [
    { ...nominees[0] },
    { ...nominees[0] },
    { ...nominees[0], subject: 'competitor' },
    { ...nominees[1] },
    { ...nominees[2] },
  ]
  const browsers = attempts.map(() => new Browser(send))
  const callbacks = await Promise.all(
    attempts.map(async (attempt, i) =>
      idp.issue(await idp.begin(browsers[i], 'google'), attempt.subject, identity(attempt)),
    ),
  )
  const responses = await Promise.all(callbacks.map((callback, i) => browsers[i].request(callback)))
  const rows = await pins()
  expect(rows).toHaveLength(3)
  const winner = rows.find((row) => row.email === nominees[0].email)
  expect(['alice-sub', 'competitor']).toContain(winner?.subject)
  expect(rows.slice(1).map((row) => row.subject)).toEqual(['bob-sub', 'carol-sub'])
  for (const [i, response] of responses.entries()) {
    if (response.status === 302) {
      expect(attempts[i].subject).toBe(rows.find((row) => row.email === attempts[i].email)?.subject)
      expect((await browsers[i].request(membersPath)).status).toBe(200)
    } else {
      expect([401, 403]).toContain(response.status)
      expect(browsers[i].cookie(sessionCookie)).toBeUndefined()
    }
  }
  expect(responses.slice(0, 3).some((response) => response.status === 302)).toBe(true)
  expect(responses.slice(3).map((response) => response.status)).toEqual([302, 302])
  expect((await audits()).map((row) => row.member_id).sort()).toEqual(rows.map((row) => row.member_id).sort())
})

it('allows replay of a pinned identity but never rebinds an address or subject', async () => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const original = nominees[0]
  const browser = new Browser(send)
  const callback = await idp.issue(await idp.begin(browser, 'google'), original.subject, identity(original))
  expect((await browser.request(callback)).status).toBe(302)
  expect((await browser.request(callback)).status).not.toBe(302)
  await idp.signedIn(send, original.subject, identity(original), 'google')
  for (const [subject, pair] of [
    ['another-sub', original],
    [original.subject, nominees[1]],
  ] as const) {
    const denied = new Browser(send)
    expect([401, 403]).toContain((await idp.login(denied, subject, identity(pair), 'google')).status)
    expect(denied.cookie(sessionCookie)).toBeUndefined()
  }
  expect(await pins()).toHaveLength(1)
  expect(await audits()).toHaveLength(1)
})

it.each([
  ['crossed north email and south domain', { email: nominees[0].email, hd: nominees[2].hd }],
  ['crossed south email and north domain', { email: nominees[2].email, hd: nominees[0].hd }],
  ['unlisted north coworker', { email: 'other@north.example', hd: 'north.example' }],
  ['unlisted south coworker', { email: 'other@south.example', hd: 'south.example' }],
] as const)('rejects %s even with an invitation', async (_label, pair) => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const owner = await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  const link = await revealInvite(
    owner,
    await owner.post(membersPath, {
      action: 'create-invite',
      role: 'admin',
      affiliation: 'internal',
    }),
    membersPath,
  )
  const denied = new Browser(send)
  expect([401, 403]).toContain(
    (await idp.acceptInvite(denied, link, 'outsider', identity(pair), 'google')).status,
  )
  expect(denied.cookie(sessionCookie)).toBeUndefined()
  expect(await account('outsider')).toBeNull()
  expect((await new Browser(send).request(link)).status).toBe(303)
  expect(await pins()).toHaveLength(1)
  expect(await audits()).toHaveLength(1)
})

it.each([
  ['missing signed verification', { token: { email_verified: undefined } }],
  ['false signed verification', { token: { email_verified: false } }],
  ['string signed verification', { token: { email_verified: 'true' } }],
  ['missing signed domain', { token: { hd: undefined } }],
  ['different signed domain', { token: { hd: 'south.example' } }],
  ['different UserInfo email', { userinfo: { email: nominees[1].email } }],
  ['different UserInfo domain', { userinfo: { hd: 'south.example' } }],
  ['false UserInfo verification', { userinfo: { email_verified: false } }],
  ['different UserInfo subject', { userinfo: { sub: 'other-sub' } }],
] as const)('rejects %s without a pin or member', async (_label, overrides) => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const valid = identity(nominees[0])
  const claims = {
    token: { ...valid.token, ...('token' in overrides ? overrides.token : {}) },
    userinfo: { ...valid.userinfo, ...('userinfo' in overrides ? overrides.userinfo : {}) },
  }
  const denied = new Browser(send)
  expect([401, 403]).toContain((await idp.login(denied, nominees[0].subject, claims, 'google')).status)
  expect(denied.cookie(sessionCookie)).toBeUndefined()
  expect(await account(nominees[0].subject)).toBeNull()
  expect(await pins()).toEqual([])
  expect(await audits()).toEqual([])
})

it.each([
  ['wrong issuer', { tokenIssuer: 'https://other.example' }],
  ['wrong audience', { tokenAudience: 'another-client' }],
  ['wrong signature', { wrongSignature: true }],
] as const)('rejects an ID token with %s', async (_label, invalid) => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const browser = new Browser(send)
  expect(
    (await idp.login(browser, nominees[0].subject, { ...identity(nominees[0]), ...invalid }, 'google'))
      .status,
  ).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await account(nominees[0].subject)).toBeNull()
  expect(await pins()).toEqual([])
  expect(await audits()).toEqual([])
})

it('does not consume an invite when admitting a nominee', async () => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const owner = await idp.signedIn(send, nominees[0].subject, identity(nominees[0]), 'google')
  const link = await revealInvite(
    owner,
    await owner.post(membersPath, {
      action: 'create-invite',
      role: 'member',
      affiliation: 'external',
    }),
    membersPath,
  )
  const browser = new Browser(send)
  expect(
    (await idp.acceptInvite(browser, link, nominees[1].subject, identity(nominees[1]), 'google')).status,
  ).toBe(302)
  expect((await browser.request(membersPath)).status).toBe(200)
  expect((await new Browser(send).request(link)).status).toBe(303)
  expect(
    await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'invite.consume'").first('n'),
  ).toBe(0)
})

it('does not promote a preexisting member when nomination is enabled', async () => {
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const ordinary = runtime({
    ADMIN_EMAILS: '',
    AUTH_GOOGLE_CLIENT_SECRET: oidcTestSecret,
    AUTH_PROVIDERS: JSON.stringify([{ ...google, workspaceAdmins: undefined, autoJoin: true }]),
  })
  await idp.signedIn(ordinary, nominees[0].subject, identity(nominees[0]), 'google')
  const before = await account(nominees[0].subject)
  expect(before).toMatchObject({ role: 'publisher', status: 'active' })
  const browser = new Browser(configured())
  const response = await idp.login(browser, nominees[0].subject, identity(nominees[0]), 'google')
  if (response.status === 302) expect((await browser.request(membersPath)).status).toBe(403)
  else expect([401, 403]).toContain(response.status)
  expect(await account(nominees[0].subject)).toEqual(before)
  expect(await pins()).toEqual([])
  expect(await audits()).toEqual([])
})

it('refuses a new pin after cutover has erased a verified address, but honors an existing pin', async () => {
  const ordinary = runtime({
    ADMIN_EMAILS: '',
    AUTH_GOOGLE_CLIENT_SECRET: oidcTestSecret,
    AUTH_PROVIDERS: JSON.stringify([{ ...google, workspaceAdmins: undefined, autoJoin: true }]),
  })
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const nominee = nominees[0]
  const earlier = { ...nominee, email: 'earlier@example.test' }
  const workspace = configured()
  const pinned = nominees[1]
  await idp.signedIn(workspace, pinned.subject, identity(pinned), 'google')
  await idp.signedIn(ordinary, 'old-subject', identity(earlier), 'google')
  await idp.signedIn(ordinary, 'old-subject', identity(nominee), 'google')
  const original = await account('old-subject')
  expect(original).toMatchObject({ role: 'publisher', status: 'active' })
  expect(
    await DB.prepare(
      "SELECT email FROM identities WHERE provider = 'google' AND subject = 'old-subject'",
    ).first('email'),
  ).toBe(nominee.email)
  await DB.prepare(`INSERT INTO identity_cutovers
    (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
    VALUES (?, 'google', 'old-subject', 'destination', 'transferred-subject', 'synthetic-approval')`)
    .bind(original?.id)
    .run()

  expect(await account('old-subject')).toBeNull()
  expect(await account('transferred-subject', 'destination')).toEqual(original)
  expect(await DB.prepare('SELECT email FROM members WHERE id = ?').bind(original?.id).first('email')).toBe(
    earlier.email,
  )
  expect(
    await DB.prepare(
      "SELECT email FROM identities WHERE provider = 'destination' AND subject = 'transferred-subject'",
    ).first('email'),
  ).toBeNull()
  const before = await DB.prepare('SELECT count(*) AS n FROM members').first('n')
  const browser = new Browser(workspace)
  expect((await idp.login(browser, 'new-google-subject', identity(nominee), 'google')).status).toBe(403)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await account('new-google-subject')).toBeNull()
  expect(await account('transferred-subject', 'destination')).toEqual(original)
  expect(await DB.prepare('SELECT count(*) AS n FROM members').first('n')).toBe(before)
  const stillPinned = await idp.signedIn(workspace, pinned.subject, identity(pinned), 'google')
  expect((await stillPinned.request(membersPath)).status).toBe(200)
  expect(await pins()).toHaveLength(1)
  expect(await audits()).toHaveLength(1)
})

it('preserves a demoted external member on fresh sign-in and prior-session revalidation', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const owner = await idp.signedIn(send, nominees[0].subject, identity(nominees[0]), 'google')
  await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  const id = await listedId(owner, membersPath, nominees[1].email)
  expect((await owner.post(membersPath, { action: 'role', id, role: 'member' })).status).toBe(303)
  expect((await owner.post(membersPath, { action: 'affiliation', id, affiliation: 'external' })).status).toBe(
    303,
  )
  const external = { id, role: 'viewer', affiliation: 'external', status: 'active' }
  expect(await account(nominees[1].subject)).toMatchObject(external)

  // Affiliation changes revoke earlier credentials; establish this session after the change.
  const prior = await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  expect(await account(nominees[1].subject)).toMatchObject(external)
  const fresh = await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  expect((await fresh.request(membersPath)).status).toBe(403)
  expect(await account(nominees[1].subject)).toMatchObject(external)

  vi.setSystemTime(start + (provider.revalidateAfterMinutes + 1) * 60_000)
  expect((await idp.revalidate(prior, nominees[1].subject, identity(nominees[1]), 'google')).status).toBe(302)
  expect((await prior.request(membersPath)).status).toBe(403)
  expect(await account(nominees[1].subject)).toMatchObject(external)
  expect(await pins()).toHaveLength(2)
  expect(await audits()).toHaveLength(2)
})

it('does not re-promote a demoted admin or recreate a removed one', async () => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  const owner = await idp.signedIn(send, nominees[0].subject, identity(nominees[0]), 'google')
  await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  const id = await listedId(owner, membersPath, nominees[1].email)
  expect((await owner.post(membersPath, { action: 'role', id, role: 'member' })).status).toBe(303)
  const demoted = await idp.signedIn(send, nominees[1].subject, identity(nominees[1]), 'google')
  expect((await demoted.request(membersPath)).status).toBe(403)
  expect(await account(nominees[1].subject)).toMatchObject({ id, role: 'publisher', status: 'active' })
  expect((await owner.post(membersPath, { action: 'remove', id })).status).toBe(303)
  const retry = new Browser(send)
  expect([401, 403]).toContain(
    (await idp.login(retry, nominees[1].subject, identity(nominees[1]), 'google')).status,
  )
  expect(retry.cookie(sessionCookie)).toBeUndefined()
  expect(await account(nominees[1].subject)).toMatchObject({ id, status: 'removed' })
  expect(await pins()).toHaveLength(2)
  expect(await audits()).toHaveLength(2)
})

it('does not recreate a pinned subject transferred to another provider', async () => {
  const send = configured()
  const idp = mockProvider('client_secret_post', undefined, issuer)
  await idp.signedIn(send, nominees[0].subject, identity(nominees[0]), 'google')
  const member = await account(nominees[0].subject)
  await DB.prepare(`INSERT INTO identity_cutovers
    (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
    VALUES (?, 'google', ?, 'destination', 'new-subject', 'synthetic-approval')`)
    .bind(member?.id, nominees[0].subject)
    .run()
  const retry = new Browser(send)
  expect([401, 403]).toContain(
    (await idp.login(retry, nominees[0].subject, identity(nominees[0]), 'google')).status,
  )
  expect(retry.cookie(sessionCookie)).toBeUndefined()
  expect(await account(nominees[0].subject)).toBeNull()
  expect(await account('new-subject', 'destination')).toMatchObject({ id: member?.id, role: 'admin' })
  expect(await pins()).toHaveLength(1)
  expect(await audits()).toHaveLength(1)
})

it.each(['changed claims', 'removed nomination'] as const)(
  'denies revalidation after %s',
  async (scenario) => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    let send = configured()
    const browser = new Browser((path, init) => send(path, init))
    const idp = mockProvider('client_secret_post', undefined, issuer)
    expect((await idp.login(browser, nominees[0].subject, identity(nominees[0]), 'google')).status).toBe(302)
    vi.setSystemTime(start + (provider.revalidateAfterMinutes + 1) * 60_000)
    expect((await idp.revalidate(browser, nominees[0].subject, identity(nominees[0]), 'google')).status).toBe(
      302,
    )
    expect((await browser.request(membersPath)).status).toBe(200)
    vi.setSystemTime(start + 2 * (provider.revalidateAfterMinutes + 1) * 60_000)
    if (scenario === 'removed nomination') send = configured(pairs.slice(1))
    const claims = scenario === 'changed claims' ? identity(nominees[1]) : identity(nominees[0])
    expect((await idp.revalidate(browser, nominees[0].subject, claims, 'google')).status).toBe(401)
    expect(browser.cookie(sessionCookie)).toBeUndefined()
    expect((await browser.request(membersPath, { headers: navigation })).status).toBe(302)
    expect(await pins()).toHaveLength(1)
    expect(await audits()).toHaveLength(1)
  },
)
