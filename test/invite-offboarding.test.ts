import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import type { Affiliation, Role } from '../src/core'
import { admin, Browser, flashNavigation, listedId, location, provider, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const members = '/admin/members'
const noAutoJoin = { AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]) }

async function createInvite(creator: Browser, role: Role, affiliation: Affiliation = 'internal') {
  const response = await creator.post(members, { action: 'create-invite', role, affiliation })
  expect(response.status).toBe(303)
  const notice = await (await creator.request(location(response), { headers: flashNavigation })).text()
  const link = /<code>(https:\/\/[^<]+\/invite\/[A-Za-z0-9_-]{43})<\/code>/.exec(notice)?.[1]
  if (!link) throw new Error('No invite URL was shown')
  return link
}

// Opens an invite in a new browser and follows it to the provider, ready for the callback.
async function beginInvite(send: ReturnType<typeof runtime>, link: string) {
  const browser = new Browser(send)
  const entry = await browser.request(link)
  expect(entry.status).toBe(303)
  const page = await (await browser.request(location(entry))).text()
  const href = /href="(\/login\/team\?invite=[\w-]{43})"/.exec(page)?.[1]
  if (!href) throw new Error('No provider link was shown')
  return { browser, start: location(await browser.request(href)) }
}

async function unusedInvites(creator: string) {
  const { results } = await db
    .prepare('SELECT token_hash AS id, role FROM invites WHERE created_by = ? AND used_at IS NULL')
    .bind(creator)
    .all<{ id: string; role: string }>()
  return results
}

async function twoAdmins() {
  const send = runtime(noAutoJoin)
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  await idp.signedIn(send, 'deputy')
  const deputyId = await listedId(owner, members, 'deputy@example.test')
  const approved = await owner.post(members, {
    action: 'admit',
    id: deputyId,
    role: 'admin',
    affiliation: 'internal',
  })
  expect(approved.status).toBe(303)
  const deputy = await idp.signedIn(send, 'deputy')
  return { send, idp, owner, deputy, deputyId }
}

const stepDowns = [
  ['removes', { action: 'remove' }],
  ['demotes', { action: 'role', role: 'member' }],
] as const

it.each(stepDowns)('revokes the unused invites of an admin that another admin %s', async (_, step) => {
  const { send, idp, owner, deputy, deputyId } = await twoAdmins()
  const deputyAdminInvite = await createInvite(deputy, 'admin')
  const deputyExternalInvite = await createInvite(deputy, 'member', 'external')
  const underway = await beginInvite(send, deputyAdminInvite)
  const ownerInvite = await createInvite(owner, 'admin')
  const revoked = await unusedInvites(deputyId)
  expect(revoked).toHaveLength(2)

  expect((await owner.post(members, { ...step, id: deputyId })).status).toBe(303)

  // A sign-in already under way through a revoked invite ends like an uninvited one.
  expect((await underway.browser.request(await idp.issue(underway.start, 'underway'))).status).toBe(302)
  expect(await (await underway.browser.request('/')).text()).toContain('Pending access')
  expect((await new Browser(send).request(deputyAdminInvite)).status).toBe(404)
  expect((await new Browser(send).request(deputyExternalInvite)).status).toBe(404)
  expect(await unusedInvites(deputyId)).toEqual([])

  const invited = await beginInvite(send, ownerInvite)
  expect((await invited.browser.request(await idp.issue(invited.start, 'invited'))).status).toBe(302)
  expect(await (await invited.browser.request('/artefacts')).text()).toContain(
    '<span class="forge-account__name" dir="auto">invited</span><span class="forge-account__role">Admin · Internal</span>',
  )

  const { results: audit } = await db
    .prepare(`SELECT member_id AS memberId, detail_json AS detail FROM audit_log WHERE action = 'invite.revoke'
      OR action = ? ORDER BY action DESC`)
    .bind(`member.${step.action}`)
    .all<{ memberId: string; detail: string }>()
  const [change, ...revocations] = audit
  expect(JSON.parse(change?.detail ?? '{}').id).toBe(deputyId)
  expect(revocations.map(({ memberId }) => memberId)).toEqual(revoked.map(() => change?.memberId))
  expect(revocations.map(({ detail }) => JSON.parse(detail).id).sort()).toEqual(
    revoked.map(({ id }) => id).sort(),
  )
})

// Invites can outlast their creator's admin role when it ended before revocation existed.
it.each([
  ['removed', "UPDATE members SET status = 'removed' WHERE id = ?"],
  ['demoted', "UPDATE members SET role = 'publisher' WHERE id = ?"],
])('admits nobody through an invite left by a %s admin', async (_, stepDown) => {
  const { send, idp, deputy, deputyId } = await twoAdmins()
  const left = await createInvite(deputy, 'member', 'external')
  const underway = await beginInvite(send, left)
  await db.prepare(stepDown).bind(deputyId).run()
  expect(await unusedInvites(deputyId)).toHaveLength(1)

  expect((await underway.browser.request(await idp.issue(underway.start, 'underway'))).status).toBe(302)
  expect(await (await underway.browser.request('/')).text()).toContain('Pending access')
  expect((await new Browser(send).request(left)).status).toBe(404)
  expect(await unusedInvites(deputyId)).toHaveLength(1)
})
