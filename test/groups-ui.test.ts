import { expect, it } from 'vitest'
import { apiAccess, forgeTools, signInToRead } from './audience-fixtures'
import {
  addMember,
  change,
  createGroup,
  groupChange,
  groupFixture,
  groupsPath,
  membersPath,
  page,
} from './groups-helpers'
import { mcpCall, read, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()

it('bounds an external manager to their manual group and never renders the instance member picker', async () => {
  const fixture = await groupFixture()
  const { owner } = fixture
  const group = await createGroup(owner, 'ceramics', 'Ceramics collaborators')
  const other = await createGroup(owner, 'letterpress', 'Letterpress collaborators')
  const manager = await addMember(fixture, 'ceramics-manager')
  const local = await addMember(fixture, 'ceramics-colleague')
  const outsider = await addMember(fixture, 'letterpress-colleague')
  const internal = await addMember(fixture, 'internal-colleague', 'internal')
  await groupChange(owner, group, 'add-manager', { memberId: manager.id })
  await groupChange(owner, group, 'add-member', { memberId: local.id })
  await groupChange(owner, other, 'add-member', { memberId: outsider.id })
  await groupChange(owner, group, 'add-member', { memberId: internal.id })

  const directory = await page(manager.browser, groupsPath)
  expect(directory).toContain('Ceramics collaborators')
  expect(directory).not.toContain('Letterpress collaborators')
  expect(await page(internal.browser, groupsPath)).toContain('Letterpress collaborators')
  const detail = await page(manager.browser, group.path)
  expect(detail).toContain('ceramics-colleague')
  expect(detail).not.toContain('internal-colleague')
  expect(detail).not.toContain('letterpress-colleague')
  expect(detail).not.toContain(outsider.id)
  expect((await manager.browser.request(membersPath)).status).toBe(403)
  expect((await outsider.browser.request(groupsPath)).status).toBe(403)
  expect((await manager.browser.request(other.path)).status).toBe(404)
  expect((await outsider.browser.request(group.path)).status).toBe(404)

  const adminOnly: Record<string, string>[] = [
    { action: 'add-member', memberId: outsider.id },
    { action: 'add-manager', memberId: outsider.id },
    { action: 'rename', name: 'Forbidden rename' },
    { action: 'delete' },
  ]
  for (const fields of adminOnly) {
    const response = await manager.browser.post(group.path, { ...fields, groupId: group.groupId })
    expect(response.status).toBe(403)
  }
  expect(
    (await manager.browser.post(other.path, { action: 'create-invite', groupId: other.groupId })).status,
  ).toBe(404)
  for (const [path, groupId] of [
    [other.path, other.groupId],
    [group.path, other.groupId],
  ]) {
    const response = await manager.browser.post(path, {
      action: 'remove-member',
      groupId,
      memberId: outsider.id,
    })
    expect(response.status).toBe(404)
  }
  await groupChange(manager.browser, group, 'remove-member', { memberId: outsider.id })
  expect(groupMemberCount(await page(owner, groupsPath), 'Letterpress collaborators')).toBe('1')

  const removed = await groupChange(manager.browser, group, 'remove-member', { memberId: local.id })
  expect(removed).toContain('Ceramics collaborators')
  expect(removed).not.toContain('ceramics-colleague')
  expect(await page(local.browser, '/artefacts')).toContain('Member · External')
})

it('makes an owner inactive and removes internal group roles and API credentials when affiliation changes', async () => {
  const fixture = await groupFixture()
  const { owner, send } = fixture
  const former = await addMember(fixture, 'former-group-owner', 'internal')
  const colleague = await addMember(fixture, 'internal-reader', 'internal')
  const group = await createGroup(owner, 'staff', 'Staff working group', 'internal')
  await groupChange(owner, group, 'add-member', { memberId: former.id })
  await groupChange(owner, group, 'add-manager', { memberId: former.id })
  expect(await page(former.browser, group.path)).toContain('Staff working group')
  expect(groupMemberCount(await page(owner, groupsPath), 'Staff working group')).toBe('1')

  const token = await apiAccess(former.browser)
  const publish = forgeTools(send, token)
  const slug = 'group-owner-notes'
  const title = 'Group owner notes'
  const content = '<h1>Working notes</h1>'
  expect(
    await publish('publish', { slug, title, mode: 'replace', files: [{ path: 'index.html', content }] }),
  ).toMatchObject({ revision: 1 })
  expect(await page(owner, '/admin/owners')).not.toContain(title)
  expect(await (await signInToRead(colleague.browser, slug)).text()).toBe(content)

  await change(owner, membersPath, { action: 'affiliation', id: former.id, affiliation: 'external' })
  expect(await page(owner, '/admin/owners')).toContain(title)
  expect((await mcpCall(send, token)).status).toBe(401)
  expect((await former.browser.request(group.path)).status).toBe(404)
  expect(groupMemberCount(await page(owner, groupsPath), 'Staff working group')).toBe('0')
  expect(await (await colleague.browser.request(`${read}/a/${slug}/`)).text()).toBe(content)

  await change(owner, membersPath, { action: 'affiliation', id: former.id, affiliation: 'internal' })
  expect((await mcpCall(send, token)).status).toBe(401)
  expect((await former.browser.request(group.path)).status).toBe(404)
})

function groupMemberCount(directory: string, name: string) {
  const row = Array.from(directory.matchAll(/<tr>(.*?)<\/tr>/gs)).find(([, cells]) => cells.includes(name))
  return /<td>(\d+)<\/td>$/.exec(row?.[1] ?? '')?.[1]
}
