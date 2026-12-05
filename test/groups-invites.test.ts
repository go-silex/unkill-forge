import { expect, it, vi } from 'vitest'
import { forgeTools, oauthAccess } from './audience-fixtures'
import {
  addMember,
  change,
  createGroup,
  groupChange,
  groupFixture,
  groupInvite,
  inviteCallback,
  membersPath,
  page,
  revealInvite,
} from './groups-helpers'
import { admin, Browser, formValue, listedId, location, manage, sessionCookie, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()

async function managedGroup() {
  const fixture = await groupFixture()
  const group = await createGroup(fixture.owner, 'orchard', 'Orchard collaborators')
  const manager = await addMember(fixture, 'orchard-manager')
  await groupChange(fixture.owner, group, 'add-manager', { memberId: manager.id })
  return { ...fixture, group, manager }
}

it('admits a new external member from a manager invitation and consumes it before the second callback', async () => {
  const { send, idp, owner, group, manager } = await managedGroup()
  const link = await groupInvite(manager.browser, group)
  const first = new Browser(send)
  const second = new Browser(send)
  const firstCallback = await inviteCallback(first, idp, link, 'new-orchard-member')
  const secondCallback = await inviteCallback(second, idp, link, 'second-orchard-visitor')

  expect((await first.request(firstCallback)).status).toBe(302)
  const member = await forgeTools(send, await oauthAccess(send, first))('whoami')
  expect(member.member).toMatchObject({ role: 'member', affiliation: 'external' })
  expect(member.member.id).toBe(await listedId(owner, membersPath, 'new-orchard-member@example.com'))
  expect(await page(manager.browser, group.path)).toContain('new-orchard-member')

  expect((await second.request(secondCallback)).status).toBe(302)
  expect(await (await second.request('/')).text()).toContain('Pending access')
  expect(await page(manager.browser, group.path)).not.toContain('second-orchard-visitor')
  expect((await send(link)).status).toBe(404)
})

it('skips an active member of the other affiliation and a removed identity before adding an existing external member', async () => {
  const fixture = await managedGroup()
  const { send, idp, owner, group, manager } = fixture
  const internal = await addMember(fixture, 'orchard-employee', 'internal')
  const removed = await addMember(fixture, 'removed-collaborator')
  const existing = await addMember(fixture, 'existing-collaborator')
  const access = forgeTools(send, await oauthAccess(send, existing.browser))
  await change(owner, membersPath, { action: 'remove', id: removed.id, expect: 'active' })
  const before = await access('whoami')
  expect(before.member).toMatchObject({ id: existing.id, affiliation: 'external', role: 'member' })
  const link = await groupInvite(manager.browser, group)

  const internalCallback = await inviteCallback(internal.browser, idp, link, 'orchard-employee')
  expect((await internal.browser.request(internalCallback)).status).toBe(302)
  expect(await page(internal.browser, '/artefacts')).toContain('Member · Internal')
  const freshRemoved = new Browser(send)
  const removedCallback = await inviteCallback(freshRemoved, idp, link, 'removed-collaborator')
  expect((await freshRemoved.request(removedCallback)).status).toBe(403)
  expect(freshRemoved.cookie(sessionCookie)).toBeUndefined()
  const available = await page(manager.browser, group.path)
  expect(available).not.toContain('orchard-employee')
  expect(available).not.toContain('removed-collaborator')
  expect(available).not.toContain('existing-collaborator')

  const existingCallback = await inviteCallback(existing.browser, idp, link, 'existing-collaborator')
  expect((await existing.browser.request(existingCallback)).status).toBe(302)
  expect((await access('whoami')).member).toEqual(before.member)
  expect(await page(manager.browser, group.path)).toContain('existing-collaborator')
  expect((await send(link)).status).toBe(404)
})

it('joins both groups when two eligible invitations finish after both sign-ins have started', async () => {
  const started = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(started)
  const fixture = await managedGroup()
  const { send, idp, owner, group, manager } = fixture
  const other = await createGroup(owner, 'binding', 'Binding collaborators')
  await groupChange(owner, other, 'add-manager', { memberId: manager.id })
  await addMember(fixture, 'returning-collaborator')
  const first = new Browser(send)
  const second = new Browser(send)
  const firstCallback = await inviteCallback(
    first,
    idp,
    await groupInvite(manager.browser, group),
    'returning-collaborator',
  )
  const secondCallback = await inviteCallback(
    second,
    idp,
    await groupInvite(manager.browser, other),
    'returning-collaborator',
  )

  vi.setSystemTime(started + 100)
  expect((await first.request(firstCallback)).status).toBe(302)
  vi.setSystemTime(started + 200)
  expect((await second.request(secondCallback)).status).toBe(302)
  expect(await page(manager.browser, group.path)).toContain('returning-collaborator')
  expect(await page(manager.browser, other.path)).toContain('returning-collaborator')
})

it.each(['revoke-invite', 'remove-manager', 'delete'] as const)(
  'falls back to pending admission if %s invalidates the invite during OIDC sign-in',
  async (action) => {
    const { send, idp, owner, group, manager } = await managedGroup()
    const link = await groupInvite(manager.browser, group)
    const invitee = new Browser(send)
    const callback = await inviteCallback(invitee, idp, link, 'interrupted-invitee')
    if (action === 'revoke-invite') {
      const inviteId = formValue(await page(manager.browser, group.path), 'inviteId')
      await groupChange(manager.browser, group, action, { inviteId })
    } else if (action === 'remove-manager') {
      await groupChange(owner, group, action, { memberId: manager.id })
    } else {
      await groupChange(owner, group, action)
      expect((await owner.request(group.path)).status).toBe(404)
      await createGroup(owner, 'orchard', 'Replacement orchard')
    }

    expect((await send(link)).status).toBe(404)
    expect((await invitee.request(callback)).status).toBe(302)
    expect(await (await invitee.request('/')).text()).toContain('Pending access')
    expect(await page(owner, group.path)).not.toContain('interrupted-invitee')
  },
)

it('keeps multi-group invite metadata scoped and invalidates the invite when a target is deleted', async () => {
  const fixture = await managedGroup()
  const { send, idp, owner, group, manager } = fixture
  const other = await createGroup(owner, 'studio', 'Studio collaborators')
  const otherManager = await addMember(fixture, 'studio-manager')
  await groupChange(owner, other, 'add-manager', { memberId: otherManager.id })
  const otherLink = await groupInvite(otherManager.browser, other)
  const issued = await adminInvite(owner, [group.groupId, other.groupId])
  const sharedLink = await revealInvite(owner, issued, membersPath)
  const detail = await page(manager.browser, group.path)
  const metadata = /<section\b[^>]*\bid="invites"[^>]*>(.*?)<\/section>/s.exec(detail)?.[1]
  expect(metadata).toContain(`By ${admin}`)
  expect(metadata).not.toContain('studio-manager')
  expect(detail).not.toContain('Studio collaborators')
  expect(detail).not.toContain(sharedLink)
  expect(metadata).not.toContain('name="inviteId"')

  const inviteId = formValue(await page(owner, group.path), 'inviteId')
  await groupChange(manager.browser, group, 'revoke-invite', { inviteId })
  const recipient = new Browser(send)
  const callback = await inviteCallback(recipient, idp, sharedLink, 'shared-recipient')

  await groupChange(owner, other, 'delete')
  expect((await send(sharedLink)).status).toBe(404)
  expect((await send(otherLink)).status).toBe(404)
  expect((await recipient.request(callback)).status).toBe(302)
  expect(await (await recipient.request('/')).text()).toContain('Pending access')
  expect(await page(manager.browser, group.path)).not.toContain('shared-recipient')
})

it('allows revoking an admin invite when the manager manages every target group', async () => {
  const fixture = await managedGroup()
  const { send, group, owner, manager } = fixture
  const other = await createGroup(owner, 'studio', 'Studio collaborators')
  await groupChange(owner, other, 'add-manager', { memberId: manager.id })
  const issued = await adminInvite(owner, [group.groupId, other.groupId])
  const link = await revealInvite(owner, issued, membersPath)
  expect((await send(link)).status).toBe(303)
  const inviteId = formValue(await page(manager.browser, group.path), 'inviteId')
  await groupChange(manager.browser, group, 'revoke-invite', { inviteId })
  expect((await send(link)).status).toBe(404)
})

it('refuses an admin invite with a mixture of internal and external groups', async () => {
  const { owner, group, manager } = await managedGroup()
  const internal = await createGroup(owner, 'operations', 'Internal operations', 'internal')
  const issued = await adminInvite(owner, [group.groupId, internal.groupId])
  expect(issued.status).toBe(303)
  const notice = await page(owner, location(issued))
  expect(notice).toContain('Invite action not allowed')
  expect(notice).not.toMatch(/\/invite\/[\w-]{43}/)
  expect(await page(manager.browser, group.path)).not.toContain(`By ${admin}`)
  expect(await page(owner, internal.path)).not.toContain(`By ${admin}`)
})

it('does not reveal a group invitation flash after the same slug is assigned to a replacement group', async () => {
  const { owner, group, manager } = await managedGroup()
  const issued = await manager.browser.post(group.path, { action: 'create-invite', groupId: group.groupId })
  expect(issued.status).toBe(303)
  const stale = location(issued)
  expect(stale.searchParams.get('flash-id')).toBeTruthy()
  await groupChange(owner, group, 'delete')
  const replacement = await createGroup(owner, 'orchard', 'Replacement orchard')
  await groupChange(owner, replacement, 'add-manager', { memberId: manager.id })
  const detail = await page(manager.browser, stale)
  expect(detail).toContain('Replacement orchard')
  expect(detail).not.toMatch(/\/invite\/[\w-]{43}/)
})

async function adminInvite(owner: Browser, groupIds: string[]) {
  const fields = new URLSearchParams({ action: 'create-invite', role: 'member', affiliation: 'external' })
  for (const id of groupIds) fields.append('groupId', id)
  return owner.request(membersPath, { method: 'POST', headers: { origin: manage }, body: fields })
}
