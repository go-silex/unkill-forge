import { expect, it } from 'vitest'
import { change, groupChange, groupsPath, identity, membersPath, page } from './groups-helpers'
import { admin, formValue, listedId, location, oidcTestSecret, provider, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const issuer = 'https://idp.example.com'
const baseProvider = { ...provider, issuer, hostedDomains: ['example.com'], autoJoin: true }
const syncedProvider = { ...baseProvider, internal: { claim: 'staff' }, groupsClaim: 'teams' }
const fields = { action: 'create', slug: 'design', name: 'Design team', affiliation: 'internal' }

async function fixture() {
  const send = runtime({
    ADMIN_EMAILS: identity(admin).userinfo.email,
    AUTH_PROVIDERS: JSON.stringify([
      syncedProvider,
      { ...baseProvider, id: 'login-only', label: 'Sign-in only' },
    ]),
    AUTH_LOGIN_ONLY_CLIENT_SECRET: oidcTestSecret,
  })
  const idp = mockProvider('client_secret_basic', undefined, issuer)
  const signIn = (subject: string, teams: string[] = []) => {
    const claims = identity(subject)
    return idp.signedIn(send, subject, { ...claims, userinfo: { ...claims.userinfo, staff: true, teams } })
  }
  return { owner: await signIn(admin), signIn }
}

it('offers only sources that sync groups, defaults to manual, and declares a synced source by provider ID', async () => {
  const { owner } = await fixture()
  const directory = await page(owner, groupsPath)
  const sources = /<select name="provider">(.*?)<\/select>/s.exec(directory)?.[1]?.trim()
  expect(sources).toMatch(/^<option value="">Manual<\/option>/)
  expect(sources).toContain('<option value="team">Synced from Test team</option>')
  expect(sources).not.toContain('login-only')

  for (const invalid of ['login-only', 'unknown']) {
    expect((await owner.post(groupsPath, { ...fields, provider: invalid })).status).toBe(400)
    expect((await owner.request(`${groupsPath}/${fields.slug}`)).status).toBe(404)
  }
  await change(owner, groupsPath, { ...fields, slug: 'manual-design', provider: '' })
  expect(await page(owner, `${groupsPath}/manual-design`)).toMatch(/<dt>Source<\/dt>\s*<dd>Manual<\/dd>/)
  expect(await change(owner, groupsPath, { ...fields, provider: 'team' })).toContain('Group created.')
  const detail = await page(owner, `${groupsPath}/${fields.slug}`)
  expect(detail).toMatch(/<dt>Source<\/dt>\s*<dd>Synced<\/dd>/)
  expect(detail).toMatch(/<dt>Provider<\/dt>\s*<dd><code>team<\/code><\/dd>/)
})

it('shows provider members read-only and refuses manual assignments and invitations for synced groups', async () => {
  const { owner, signIn } = await fixture()
  await change(owner, groupsPath, { ...fields, provider: 'team' })
  const path = `${groupsPath}/${fields.slug}`
  const member = await signIn('design-member', [fields.slug])
  const candidate = await signIn('design-candidate')
  expect((await candidate.post(groupsPath, { ...fields, slug: 'not-admin', provider: 'team' })).status).toBe(
    403,
  )
  expect((await member.request(path)).status).toBe(404)
  const memberId = await listedId(owner, membersPath, 'design-member@example.com')
  const candidateId = await listedId(owner, membersPath, 'design-candidate@example.com')

  const detail = await page(owner, path)
  const groupId = formValue(detail, 'groupId')
  expect(detail).toContain('design-member@example.com')
  expect(detail).not.toContain('design-candidate@example.com')
  expect(detail).toContain('Membership is synced from the provider and cannot be edited here.')
  expect(detail).not.toMatch(/value="(?:add-member|remove-member|add-manager|remove-manager|create-invite)"/)
  expect(detail).not.toContain('id="managers"')
  expect(detail).not.toContain('id="invites"')
  for (const [action, target] of [
    ['add-member', candidateId],
    ['remove-member', memberId],
    ['add-manager', memberId],
    ['remove-manager', memberId],
  ]) {
    expect((await owner.post(path, { action, groupId, memberId: target })).status).toBe(403)
  }
  expect((await owner.post(path, { action: 'create-invite', groupId })).status).toBe(403)
  expect(
    (await owner.post(path, { action: 'revoke-invite', groupId, inviteId: 'a'.repeat(43) })).status,
  ).toBe(403)
  const unchanged = await page(owner, path)
  expect(unchanged).toContain('design-member@example.com')
  expect(unchanged).not.toContain('design-candidate@example.com')

  const adminInvite = await owner.post(membersPath, {
    action: 'create-invite',
    role: 'member',
    affiliation: 'internal',
    groupId,
  })
  expect(adminInvite.status).toBe(303)
  expect(await page(owner, location(adminInvite))).toContain('Invite action not allowed')

  const manual = { ...fields, slug: 'design-manual', name: 'Manual design team' }
  await change(owner, groupsPath, manual)
  const manualPath = `${groupsPath}/${manual.slug}`
  const manualDetail = await page(owner, manualPath)
  const manualId = formValue(manualDetail, 'groupId')
  expect(manualDetail).toContain('value="create-invite"')
  const changed = await groupChange(owner, { path: manualPath, groupId: manualId }, 'add-member', {
    memberId: candidateId,
  })
  expect(changed).toContain('design-candidate@example.com')
})
