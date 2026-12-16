import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { directory } from './directory-http'
import { setupStorage } from './http'

setupStorage()
const db = (env as typeof env & { DB: D1Database }).DB
type Page = {
  members: { subject: string; status: string }[]
  groups: {
    groupId: string
    status: string
    binding: { source: string; externalType: string; externalId: string }
    memberCount: number
  }[]
  subjects: string[]
  nextCursor: string | null
}
const page = async (response: Response) => response.json() as Promise<Page>

it('lists only provider-bound human members, sorted and filtered across pages', async () => {
  const d = directory()
  for (const subject of ['zulu', 'alpha', 'middle']) expect((await d.member(subject)).status).toBe(201)
  await d.member('middle', { status: 'removed' })
  await d.member('foreign', {}, 'beta')
  await db.batch([
    db.prepare(
      "INSERT INTO members (id, name, kind, role, affiliation, status, created_at) VALUES ('manual', 'Manual', 'human', 'publisher', 'internal', 'active', 1)",
    ),
    db.prepare(
      "INSERT INTO members (id, name, kind, role, affiliation, status, created_at) VALUES ('bot', 'Bot', 'bot', 'publisher', 'internal', 'active', 1)",
    ),
    db.prepare(
      "INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at) VALUES ('alpha', 'bot-subject', 'bot', 0, 0)",
    ),
  ])
  const first = await page(await d.request('/members?limit=1'))
  expect(first.members.map((m) => m.subject)).toEqual(['alpha'])
  expect(first.nextCursor).toBeTruthy()
  const rest = await page(
    await d.request(`/members?limit=2&cursor=${encodeURIComponent(first.nextCursor as string)}`),
  )
  expect(rest.members.map((m) => [m.subject, m.status])).toEqual([
    ['middle', 'removed'],
    ['zulu', 'active'],
  ])
  expect(rest.nextCursor).toBeNull()
  expect((await page(await d.request('/members?status=active'))).members.map((m) => m.subject)).toEqual([
    'alpha',
    'zulu',
  ])
  expect((await page(await d.request('/members?status=removed'))).members.map((m) => m.subject)).toEqual([
    'middle',
  ])
  expect((await page(await d.request('/members', {}, 'beta'))).members.map((m) => m.subject)).toEqual([
    'foreign',
  ])
  expect(
    (await d.request(`/members?cursor=${encodeURIComponent(first.nextCursor as string)}`, {}, 'beta')).status,
  ).toBe(400)
  expect(
    (await d.request(`/members?status=active&cursor=${encodeURIComponent(first.nextCursor as string)}`))
      .status,
  ).toBe(400)
})

it('paginates past maximum-length Unicode identifiers without changing their values', async () => {
  const d = directory()
  const longId = '😀'.repeat(256)
  const longSubject = '😀'.repeat(255)
  expect((await d.group('unit', longId)).status).toBe(201)
  expect((await d.group('unit', 'z')).status).toBe(201)
  expect((await d.group('unit', '😁')).status).toBe(201)
  expect((await d.member(longSubject, { name: 'Unicode member' })).status).toBe(201)
  expect((await d.member('z')).status).toBe(201)
  expect((await d.member('😁')).status).toBe(201)
  const groups = await page(await d.request('/groups?limit=1'))
  const groupMiddle = await page(
    await d.request(`/groups?limit=1&cursor=${encodeURIComponent(groups.nextCursor as string)}`),
  )
  expect(groupMiddle.groups[0].binding.externalId).toBe(longId)
  const groupLast = await page(
    await d.request(`/groups?limit=1&cursor=${encodeURIComponent(groupMiddle.nextCursor as string)}`),
  )
  expect(groupLast.groups[0].binding.externalId).toBe('😁')
  const members = await page(await d.request('/members?limit=1'))
  const memberMiddle = await page(
    await d.request(`/members?limit=1&cursor=${encodeURIComponent(members.nextCursor as string)}`),
  )
  expect(memberMiddle.members[0].subject).toBe(longSubject)
  const memberLast = await page(
    await d.request(`/members?limit=1&cursor=${encodeURIComponent(memberMiddle.nextCursor as string)}`),
  )
  expect(memberLast.members[0].subject).toBe('😁')
})

it('sorts groups and members, scopes cursors and filters, and decodes external IDs exactly once', async () => {
  const d = directory()
  const special = 'équipe/%2F 雪'
  await d.group('unit', 'z')
  await d.group('unit', special)
  await d.group('team', 'a', { status: 'active' })
  await d.group('team', 'archived')
  await d.group('team', 'archived', { status: 'archived' })
  await d.group('unit', 'foreign', {}, 'beta')
  await db
    .prepare(
      "INSERT INTO groups (id, slug, name, affiliation, created_at) VALUES ('manual', 'manual', 'Manual', 'internal', 1)",
    )
    .run()
  for (const subject of ['zoe', 'alice', 'mélanie']) await d.member(subject)
  const path = `/groups/unit/${encodeURIComponent(special)}/members`
  expect((await d.put(path, { subjects: ['zoe', 'alice', 'mélanie'] })).status).toBe(200)
  const first = await page(await d.request('/groups?limit=1'))
  expect(first.groups[0].binding).toMatchObject({ source: 'alpha', externalType: 'team', externalId: 'a' })
  const rest = await page(
    await d.request(`/groups?limit=10&cursor=${encodeURIComponent(first.nextCursor as string)}`),
  )
  expect(rest.groups.map((g) => [g.binding.externalType, g.binding.externalId, g.status])).toEqual([
    ['team', 'archived', 'archived'],
    ['unit', 'z', 'active'],
    ['unit', special, 'active'],
  ])
  expect(rest.groups.find((g) => g.binding.externalId === special)?.memberCount).toBe(3)
  expect(
    (await page(await d.request('/groups?externalType=team&status=active'))).groups.map(
      (g) => g.binding.externalId,
    ),
  ).toEqual(['a'])
  expect(
    (await page(await d.request('/groups?status=archived'))).groups.map((g) => g.binding.externalId),
  ).toEqual(['archived'])
  expect(
    (await page(await d.request('/groups', {}, 'beta'))).groups.map((g) => g.binding.externalId),
  ).toEqual(['foreign'])
  const members = await page(await d.request(`${path}?limit=1`))
  expect(members.subjects).toEqual(['alice'])
  const next = await page(
    await d.request(`${path}?limit=5&cursor=${encodeURIComponent(members.nextCursor as string)}`),
  )
  expect(next.subjects).toEqual(['mélanie', 'zoe'])
  expect(next.nextCursor).toBeNull()
  expect(
    (await d.request(`/groups?cursor=${encodeURIComponent(first.nextCursor as string)}`, {}, 'beta')).status,
  ).toBe(400)
  expect(
    (await d.request(`/groups?externalType=team&cursor=${encodeURIComponent(first.nextCursor as string)}`))
      .status,
  ).toBe(400)
  expect((await d.request(`/members?cursor=${encodeURIComponent(first.nextCursor as string)}`)).status).toBe(
    400,
  )
  expect(
    (await d.request(`/groups/unit/z/members?cursor=${encodeURIComponent(members.nextCursor as string)}`))
      .status,
  ).toBe(400)
  expect((await d.request(`/groups/unit/${encodeURIComponent('équipe// 雪')}/members`)).status).toBe(404)
  for (const url of [
    '/groups?cursor=not-a-cursor',
    '/members?cursor=garbage',
    `${path}?cursor=%25`,
    '/groups?limit=201',
    `${path}?limit=501`,
    '/groups?status=wrong',
  ]) {
    expect((await d.request(url)).status).toBe(400)
  }
  const cursor = first.nextCursor as string
  expect((await d.request(`/groups?cursor=${encodeURIComponent(`${cursor}tampered`)}`)).status).toBe(400)
})
