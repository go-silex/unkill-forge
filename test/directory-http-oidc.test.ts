import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { oauthAccess } from './audience-fixtures'
import { alphaToken } from './directory-http'
import { createGroup, groupInvite } from './groups-helpers'
import {
  admin,
  Browser,
  mcpCall,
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
const claims = (workforce: boolean) => ({ userinfo: { workforce } })
const freshness = (provider.revalidateAfterMinutes + 1) * 60_000

function fixture(directorySync = true) {
  const send = runtime({
    AUTH_PROVIDERS: JSON.stringify([
      { ...provider, id: 'alpha', directorySync, internal: { claim: 'workforce' } },
    ]),
    AUTH_ALPHA_CLIENT_SECRET: oidcTestSecret,
    DIRECTORY_ALPHA_TOKEN: alphaToken,
  })
  const member = (subject: string, affiliation: 'internal' | 'external') =>
    send(`/api/directory/alpha/members/${encodeURIComponent(subject)}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${alphaToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: subject, affiliation, status: 'active' }),
    })
  return { send, member }
}

async function state(subject: string) {
  return DB.prepare(`SELECT m.id, m.affiliation, m.role, m.status FROM members m
    JOIN identities i ON i.member_id = m.id WHERE i.provider = 'alpha' AND i.subject = ?`)
    .bind(subject)
    .first<{ id: string; affiliation: string; role: string; status: string }>()
}

it('keeps the directory affiliation on fresh sign-in and revalidation despite stale internal claims', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { send, member } = fixture()
  const idp = mockProvider()
  await idp.signedIn(send, admin, claims(true), 'alpha')
  expect((await member('person', 'internal')).status).toBe(201)
  const browser = await idp.signedIn(send, 'person', claims(true), 'alpha')
  expect((await member('person', 'external')).status).toBe(200)
  expect(await state('person')).toMatchObject({ affiliation: 'external', role: 'viewer' })
  await idp.signedIn(send, 'person', claims(true), 'alpha')
  expect(await state('person')).toMatchObject({ affiliation: 'external', role: 'viewer' })
  vi.setSystemTime(start + freshness)
  expect((await idp.revalidate(browser, 'person', claims(true), 'alpha')).status).toBe(302)
  expect(await state('person')).toMatchObject({ affiliation: 'external', role: 'viewer' })
})

it('uses the live directory affiliation for group invitations and their audit', async () => {
  const { send, member } = fixture()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, claims(true), 'alpha')
  const outside = await createGroup(owner, 'outside', 'Outside', 'external')
  const inside = await createGroup(owner, 'inside', 'Inside', 'internal')
  expect((await member('person', 'external')).status).toBe(201)
  await idp.signedIn(send, 'person', claims(true), 'alpha')
  const person = await state('person')
  if (!person) throw new Error('Missing directory member')
  const browser = new Browser(send)
  const insideLink = await groupInvite(owner, inside)
  expect((await idp.acceptInvite(browser, insideLink, 'person', claims(true), 'alpha')).status).toBe(302)
  expect(
    await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ?').bind(person.id).first(),
  ).toBeNull()
  const outsideLink = await groupInvite(owner, outside)
  expect((await idp.acceptInvite(browser, outsideLink, 'person', claims(true), 'alpha')).status).toBe(302)
  expect(
    await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ?')
      .bind(person.id)
      .first('group_id'),
  ).toBe(outside.groupId)
  const audit = await DB.prepare(
    "SELECT detail_json FROM audit_log WHERE action = 'invite.consume' ORDER BY rowid DESC LIMIT 1",
  ).first<string>('detail_json')
  expect(audit && JSON.parse(audit)).toMatchObject({ affiliation: 'external', groupIds: [outside.groupId] })
  expect(await state('person')).toMatchObject({ affiliation: 'external', role: 'viewer' })
})

it('uses claims for initial auto-join and pending invitation admission', async () => {
  const { send } = fixture()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, claims(true), 'alpha')
  await idp.signedIn(send, 'new-external', claims(false), 'alpha')
  expect(await state('new-external')).toMatchObject({
    affiliation: 'external',
    role: 'viewer',
    status: 'active',
  })

  const outside = await createGroup(owner, 'pending-outside', 'Pending outside', 'external')
  const link = await groupInvite(owner, outside)
  const pending = new Browser(send)
  expect((await idp.acceptInvite(pending, link, 'invited', claims(false), 'alpha')).status).toBe(302)
  const member = await state('invited')
  expect(member).toMatchObject({ affiliation: 'external', role: 'viewer', status: 'active' })
  expect(
    await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ?')
      .bind(member?.id)
      .first('group_id'),
  ).toBe(outside.groupId)
})

it('retains the verified external claim denial for administrators', async () => {
  const { send } = fixture()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, claims(true), 'alpha')
  const rejected = new Browser(send)
  expect((await idp.login(rejected, admin, claims(false), 'alpha')).status).toBe(401)
  expect(rejected.cookie(sessionCookie)).toBeUndefined()
  expect((await state(admin))?.role).toBe('admin')
  expect((await owner.request('/artefacts')).status).not.toBe(200)
})

it('denies and revokes an administrator revalidating with an external claim', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { send } = fixture()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, claims(true), 'alpha')
  vi.setSystemTime(start + freshness)
  expect((await idp.revalidate(owner, admin, claims(false), 'alpha')).status).toBe(401)
  expect(owner.cookie(sessionCookie)).toBeUndefined()
  expect((await state(admin))?.role).toBe('admin')
})

it.each(['.', '..'])('refuses dot-segment subject %s when directory sync is enabled', async (subject) => {
  const { send } = fixture()
  const browser = new Browser(send)
  expect((await mockProvider().login(browser, subject, claims(true), 'alpha')).status).toBe(401)
  expect(browser.cookie(sessionCookie)).toBeUndefined()
  expect(await state(subject)).toBeNull()
})

it.each(['.', '..'])(
  'only revokes the initiating session when revalidation switches to %s',
  async (subject) => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    const { send } = fixture()
    const idp = mockProvider()
    const initiating = await idp.signedIn(send, 'person', claims(true), 'alpha')
    const other = await idp.signedIn(send, 'person', claims(true), 'alpha')
    const token = await oauthAccess(send, other)
    expect((await mcpCall(send, token)).status).toBe(200)

    vi.setSystemTime(start + freshness)
    expect((await idp.revalidate(initiating, subject, claims(true), 'alpha')).status).toBe(401)
    expect(initiating.cookie(sessionCookie)).toBeUndefined()
    expect(
      await DB.prepare('SELECT COUNT(*) AS count FROM sessions WHERE subject = ? AND revoked_at IS NULL')
        .bind('person')
        .first('count'),
    ).toBe(1)
    expect((await mcpCall(send, token)).status).toBe(200)
    expect((await idp.revalidate(other, 'person', claims(true), 'alpha')).status).toBe(302)
    expect(other.cookie(sessionCookie)).toBeTruthy()
  },
)

it('revokes an existing dot-segment session on directory-enabled revalidation', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const legacy = fixture(false)
  const enabled = fixture()
  const idp = mockProvider()
  const old = await idp.signedIn(legacy.send, '.', claims(true), 'alpha')
  const cookie = old.cookie(sessionCookie)
  if (!cookie) throw new Error('Missing session')
  const browser = new Browser((path, init) => {
    const headers = new Headers(init?.headers)
    headers.set('cookie', `${sessionCookie}=${cookie}; ${headers.get('cookie') ?? ''}`)
    return enabled.send(path, { ...init, headers })
  })
  vi.setSystemTime(start + freshness)
  expect((await idp.revalidate(browser, '.', claims(true), 'alpha')).status).toBe(401)
  expect(
    await DB.prepare('SELECT revoked_at FROM sessions WHERE subject = ?').bind('.').first('revoked_at'),
  ).not.toBeNull()
})
