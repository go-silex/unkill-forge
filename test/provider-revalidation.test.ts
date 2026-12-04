import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { apiAccess, oauthAccess } from './audience-fixtures'
import { membersPath } from './groups-helpers'
import {
  admin,
  Browser,
  location,
  mcpCall,
  oidcTestSecret,
  provider,
  runtime,
  sessionCookie,
  setupStorage,
  whoami,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB } = env as typeof env & { DB: D1Database }
const groupsConfig = {
  ...provider,
  internal: { claim: 'workforce' },
  groupsClaim: 'teams',
}
const freshness = (provider.revalidateAfterMinutes + 1) * 60_000

function freezeTime() {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  return start
}

async function membershipId(subject: string) {
  const id = await DB.prepare('SELECT member_id FROM identities WHERE provider = ? AND subject = ?')
    .bind('team', subject)
    .first<string>('member_id')
  if (!id) throw new Error('Expected a member for the provider identity')
  return id
}

async function memberships(memberId: string) {
  const { results } = await DB.prepare(`SELECT g.slug FROM group_members gm
    JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = ? ORDER BY g.slug`)
    .bind(memberId)
    .all<{ slug: string }>()
  return results.map(({ slug }) => slug)
}

it('replaces only this provider’s synced memberships from UserInfo at each freshness check', async () => {
  const start = freezeTime()
  const send = runtime({
    AUTH_PROVIDERS: JSON.stringify([groupsConfig, { ...groupsConfig, id: 'another' }]),
    AUTH_ANOTHER_CLIENT_SECRET: oidcTestSecret,
  })
  const idp = mockProvider()
  await idp.signedIn(send, admin)
  const adminId = await membershipId(admin)
  const seed = DB.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
  await DB.batch([
    seed.bind('initial', 'initial', 'Initial team', 'internal', 'team', adminId, start),
    seed.bind('replacement', 'replacement', 'Replacement team', 'internal', 'team', adminId, start),
    seed.bind('outside', 'outside', 'Other affiliation', 'external', 'team', adminId, start),
    seed.bind('other', 'other', 'Other provider', 'internal', 'another', adminId, start),
    seed.bind('unlisted', 'unlisted', 'Other provider, not listed', 'internal', 'another', adminId, start),
    seed.bind('manual', 'manual', 'Manual team', 'internal', null, adminId, start),
  ])

  const subject = 'team-member'
  const browser = await idp.signedIn(send, subject, {
    token: { workforce: false, teams: ['replacement'] },
    userinfo: { workforce: true, teams: ['initial', 'outside', 'other', 'unknown'] },
  })
  const memberId = await membershipId(subject)
  expect(await memberships(memberId)).toEqual(['initial'])
  const add = DB.prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
    VALUES (?, ?, ?, ?)`)
  await DB.batch([add.bind('manual', memberId, adminId, start), add.bind('unlisted', memberId, null, start)])

  vi.setSystemTime(start + freshness)
  const refreshed = await idp.revalidate(browser, subject, {
    userinfo: { teams: ['replacement', 'other', 'outside', 'unknown'] },
  })
  expect(refreshed.status).toBe(302)
  expect(await memberships(memberId)).toEqual(['manual', 'replacement', 'unlisted'])

  vi.setSystemTime(start + 2 * freshness)
  const absent = await idp.revalidate(browser, subject, { token: { teams: ['replacement'] } })
  expect(absent.status).toBe(302)
  expect(await memberships(memberId)).toEqual(['manual', 'unlisted'])
  expect((await browser.request('/artefacts')).status).toBe(200)
})

it('applies an external affiliation on revalidation and cleans up internal groups and credentials', async () => {
  const start = freezeTime()
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([groupsConfig]) })
  const idp = mockProvider()
  await idp.signedIn(send, admin)
  const adminId = await membershipId(admin)
  const subject = 'changed-affiliation'
  const browser = await idp.signedIn(send, subject, { userinfo: { workforce: true } })
  const memberId = await membershipId(subject)
  const apiToken = await apiAccess(browser)
  const grant = await oauthAccess(send, browser)
  expect(await whoami(send, grant)).toMatchObject({ affiliation: 'internal' })
  expect(await whoami(send, apiToken)).toMatchObject({ id: memberId })
  const seed = DB.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
  await DB.batch([
    seed.bind('staff', 'staff', 'Staff', 'internal', null, adminId, start),
    seed.bind('partners', 'partners', 'Partners', 'external', 'team', adminId, start),
    DB.prepare(
      'INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES (?, ?, ?, ?)',
    ).bind('staff', memberId, adminId, start),
    DB.prepare(
      'INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES (?, ?, ?, ?)',
    ).bind('staff', memberId, adminId, start),
  ])

  vi.setSystemTime(start + freshness)
  const response = await idp.revalidate(browser, subject, {
    userinfo: { workforce: false, teams: ['partners'] },
  })
  expect(response.status).toBe(302)
  expect(await whoami(send, grant)).toMatchObject({ id: memberId, affiliation: 'external' })
  expect((await mcpCall(send, apiToken)).status).toBe(401)
  expect(await memberships(memberId)).toEqual(['partners'])
  const management = await DB.prepare('SELECT group_id FROM group_managers WHERE member_id = ?')
    .bind(memberId)
    .first()
  expect(management).toBeNull()
})

it('refuses to revalidate or sign in an existing admin declared external', async () => {
  const start = freezeTime()
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([groupsConfig]) })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  expect((await owner.request(membersPath)).status).toBe(200)
  const grant = await oauthAccess(send, owner)
  vi.setSystemTime(start + freshness)
  const external = { userinfo: { workforce: false } }
  expect((await idp.revalidate(owner, admin, external)).status).toBe(401)
  expect(owner.cookie(sessionCookie)).toBeUndefined()
  expect((await mcpCall(send, grant)).status).toBe(401)
  expect((await idp.login(new Browser(send), admin, external)).status).toBe(401)

  vi.setSystemTime(start + freshness + 1_000)
  const restored = await idp.signedIn(send, admin, { userinfo: { workforce: true } })
  expect((await restored.request(membersPath)).status).toBe(200)
})

it('revokes the subject across sessions and prior OAuth grants for an oversized verified groups claim (C6)', async () => {
  const start = freezeTime()
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([groupsConfig]) })
  const idp = mockProvider()
  const subject = 'over-limit'
  const teams = Array.from({ length: 200 }, (_, index) => `unknown-${index}`)
  const claims = { userinfo: { workforce: true, teams } }
  const original = await idp.signedIn(send, subject, claims)
  const originalGrant = await oauthAccess(send, original)
  vi.setSystemTime(start + 5 * 60_000)
  const otherSession = await idp.signedIn(send, subject, { ...claims, sid: 'another-device' })
  const otherGrant = await oauthAccess(send, otherSession)
  const unrelated = await idp.signedIn(send, 'unrelated', { userinfo: { workforce: true } })
  const unrelatedGrant = await oauthAccess(send, unrelated)
  vi.setSystemTime(start + freshness)
  expect((await otherSession.request('/artefacts')).status).toBe(200)
  expect(await whoami(send, otherGrant)).toMatchObject({ name: subject })

  const oversized = { userinfo: { workforce: true, teams: [...teams, 'one-too-many'] } }
  expect((await idp.revalidate(original, subject, oversized)).status).toBe(401)
  expect(original.cookie(sessionCookie)).toBeUndefined()
  expect(location(await otherSession.request('/')).pathname).toBe('/login')
  expect((await mcpCall(send, originalGrant)).status).toBe(401)
  expect((await mcpCall(send, otherGrant)).status).toBe(401)
  expect(await whoami(send, unrelatedGrant)).toMatchObject({ name: 'unrelated' })
  expect((await unrelated.request('/artefacts')).status).toBe(200)
})
