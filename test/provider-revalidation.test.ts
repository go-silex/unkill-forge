import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { apiAccess, forgeTools, oauthAccess, signInToRead } from './audience-fixtures'
import { membersPath } from './groups-helpers'
import {
  admin,
  Browser,
  location,
  mcpCall,
  navigation,
  oidcTestSecret,
  provider,
  read,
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

it('replaces only this provider’s synced groups and ends their artefact access on revalidation', async () => {
  const start = freezeTime()
  const send = runtime({
    AUTH_PROVIDERS: JSON.stringify([groupsConfig, { ...groupsConfig, id: 'another' }]),
    AUTH_ANOTHER_CLIENT_SECRET: oidcTestSecret,
  })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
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
  const slug = 'synced-team-brief'
  const canonical = `${read}/a/${slug}/`
  const path = 'index.html'
  const content = 'Synced team brief'
  const publish = forgeTools(send, await apiAccess(owner))
  const reader = forgeTools(send, await oauthAccess(send, browser))
  expect(
    await publish('publish', {
      slug,
      mode: 'replace',
      files: [{ path, content }],
      expectedRevision: 0,
      audience: { internalAccess: 'none', groups: [{ group: 'initial', access: 'reader' }] },
    }),
  ).toEqual({ revision: 1, url: canonical })
  expect(await reader('read_file', { slug, path })).toMatchObject({ text: content })
  expect(await (await signInToRead(browser, slug)).text()).toBe(content)
  expect((await browser.request(`/artefacts/${slug}`)).status).toBe(200)
  const add = DB.prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
    VALUES (?, ?, ?, ?)`)
  await DB.batch([add.bind('manual', memberId, adminId, start), add.bind('unlisted', memberId, null, start)])

  vi.setSystemTime(start + freshness)
  const first = location(await browser.request('/artefacts', { headers: navigation }))
  const second = location(await browser.request('/artefacts', { headers: navigation }))
  vi.setSystemTime(start + freshness + 100)
  expect(
    (await browser.request(await idp.issue(first, subject, { userinfo: { teams: ['initial'] } }))).status,
  ).toBe(302)
  expect(await memberships(memberId)).toEqual(['initial', 'manual', 'unlisted'])
  vi.setSystemTime(start + freshness + 200)
  const refreshed = await browser.request(
    await idp.issue(second, subject, {
      userinfo: { teams: ['replacement', 'other', 'outside', 'unknown'] },
    }),
  )
  expect(refreshed.status).toBe(302)
  expect(await memberships(memberId)).toEqual(['manual', 'replacement', 'unlisted'])
  expect(await reader('read_file', { slug, path })).toMatchObject({ error: 'not_found' })
  expect((await browser.request(canonical, { headers: navigation })).status).toBe(404)
  expect((await browser.request(`/artefacts/${slug}`)).status).toBe(404)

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

it.each(['sign-in', 'revalidation'] as const)(
  'durably revokes an admin’s credentials on an external %s claim',
  async (path) => {
    const start = freezeTime()
    const send = runtime({ AUTH_PROVIDERS: JSON.stringify([groupsConfig]) })
    const idp = mockProvider()
    const owner = await idp.signedIn(send, admin)
    expect((await owner.request(membersPath)).status).toBe(200)
    const apiToken = await apiAccess(owner)
    const grant = await oauthAccess(send, owner)
    vi.setSystemTime(start + freshness)
    const external = { userinfo: { workforce: false } }
    const refused =
      path === 'revalidation'
        ? await idp.revalidate(owner, admin, external)
        : await idp.login(new Browser(send), admin, external)
    expect(refused.status).toBe(401)
    expect(location(await owner.request('/')).pathname).toBe('/login')
    expect((await mcpCall(send, grant)).status).toBe(401)
    expect((await mcpCall(send, apiToken)).status).toBe(401)

    vi.setSystemTime(start + freshness + 1_000)
    const restored = await idp.signedIn(send, admin, { userinfo: { workforce: true } })
    expect((await restored.request(membersPath)).status).toBe(200)
    expect((await mcpCall(send, apiToken)).status).toBe(401)
    expect((await mcpCall(send, grant)).status).toBe(401)
  },
)

it('requires a new login after manually admitting an external OIDC applicant as admin', async () => {
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([{ ...groupsConfig, autoJoin: false }]) })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const subject = 'pending-admin'
  const external = { userinfo: { workforce: false } }
  const applicant = await idp.signedIn(send, subject, external)
  expect(
    (
      await owner.post(membersPath, {
        action: 'admit',
        id: await membershipId(subject),
        role: 'admin',
        affiliation: 'internal',
      })
    ).status,
  ).toBe(303)
  expect(location(await applicant.request('/')).pathname).toBe('/login')
  expect((await idp.login(applicant, subject, external)).status).toBe(401)
  expect(applicant.cookie(sessionCookie)).toBeUndefined()
})

it('retires old OIDC credentials on manual promotion and accepts a fresh non-external proof', async () => {
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([groupsConfig]) })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const subject = 'promoted-admin'
  const candidate = await idp.signedIn(send, subject, { userinfo: { workforce: true } })
  const id = await membershipId(subject)
  const apiToken = await apiAccess(candidate)
  const grant = await oauthAccess(send, candidate)
  const previousFlow = await idp.begin(candidate)

  expect((await owner.post(membersPath, { action: 'role', id, role: 'admin' })).status).toBe(303)
  expect((await candidate.request(await idp.issue(previousFlow, subject))).status).toBe(401)
  expect(location(await candidate.request('/')).pathname).toBe('/login')
  expect((await mcpCall(send, apiToken)).status).toBe(401)
  expect((await mcpCall(send, grant)).status).toBe(401)

  const fresh = await idp.signedIn(send, subject, { userinfo: { workforce: true } })
  expect((await fresh.request(membersPath)).status).toBe(200)
  expect(await whoami(send, await apiAccess(fresh))).toMatchObject({ id, role: 'admin' })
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
