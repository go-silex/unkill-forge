import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { groupChange, groupFixture, groupsPath, page } from './groups-helpers'
import { manage, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }
const insertGroup = `INSERT INTO groups (id, slug, name, affiliation, provider, kind, status, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, 1)`

it('filters by kind, affiliation and status, with localized and fallback labels', async () => {
  const { owner } = await groupFixture({
    GROUP_KINDS: JSON.stringify([{ id: 'team', label: { en: 'Working team', fr: 'Équipe de travail' } }]),
  })
  const seed = db.prepare(insertGroup)
  await db.batch([
    seed.bind(crypto.randomUUID(), 'current', 'Current roster', 'internal', 'team', 'team', 'active'),
    seed.bind(crypto.randomUUID(), 'older', 'Older roster', 'internal', 'team', 'historic', 'archived'),
    seed.bind(crypto.randomUUID(), 'guests', 'Guest roster', 'external', 'team', 'team', 'active'),
    seed.bind(crypto.randomUUID(), 'workshop', 'Workshop roster', 'internal', null, 'workshop', 'active'),
    seed.bind(crypto.randomUUID(), 'manual', 'Manual roster', 'internal', null, null, 'active'),
  ])

  const english = await page(owner, '/groups')
  expect(english).toContain('Working team')
  expect(english).toContain('Uncategorized')
  expect(english).toContain('<option value="workshop">workshop</option>')
  expect(english).toContain('<option value="historic">historic</option>')
  expect(english).toContain('Test team')
  expect(english).not.toContain('Older roster')

  const filtered = await page(owner, '/groups?kind=team&affiliation=internal')
  expect(filtered).toContain('Current roster')
  expect(filtered).not.toMatch(/Guest roster|Manual roster|Older roster|Workshop roster/)
  const unclassified = await page(owner, '/groups?kind=-')
  expect(unclassified).toContain('Manual roster')
  expect(unclassified).not.toMatch(/Current roster|Workshop roster/)

  const response = await owner.request('/groups?status=archived&kind=historic&affiliation=internal', {
    headers: { 'Accept-Language': 'fr' },
  })
  expect(response.status).toBe(200)
  const french = await response.text()
  expect(french).toContain('Équipe de travail')
  expect(french).toContain('Archivé')
  expect(french).toContain('Older roster')
  expect(french).not.toMatch(/Current roster|Guest roster/)
  expect((await owner.request('/groups?status=unknown')).status).toBe(400)
})

it('keeps continuation scoped to the selected status, kind and affiliation', async () => {
  const { owner } = await groupFixture()
  const seed = db.prepare(insertGroup)
  await db.batch(
    Array.from({ length: 51 }, (_, n) => {
      const slug = `studio-${String(n).padStart(2, '0')}`
      return seed.bind(crypto.randomUUID(), slug, slug, 'internal', null, 'workshop', 'archived')
    }),
  )
  const initial = await page(owner, '/groups?status=archived&kind=workshop&affiliation=internal')
  expect(initial).toContain('studio-00')
  expect(initial).not.toContain('studio-50')
  const next = initial.match(/class="forge-page-link" href="([^"]+)"/)?.[1]
  if (!next) throw new Error('Expected a group continuation')
  const continuation = new URL(next.replaceAll('&amp;', '&'), manage)
  expect(continuation.searchParams.get('kind')).toBe('workshop')
  expect(continuation.searchParams.get('affiliation')).toBe('internal')
  expect(continuation.searchParams.get('status')).toBe('archived')
  const last = await page(owner, continuation)
  expect(last).toContain('studio-50')
  expect(last).not.toContain('studio-00')
  continuation.searchParams.set('status', 'active')
  expect((await owner.request(continuation)).status).toBe(400)
})

it('disables manual creation without changing existing manual group administration', async () => {
  const { owner } = await groupFixture({ ALLOW_MANUAL_GROUPS: 'false' })
  expect(await page(owner, groupsPath)).not.toContain('value="create"')
  expect(
    (
      await owner.post(groupsPath, {
        action: 'create',
        slug: 'blocked',
        name: 'Blocked group',
        affiliation: 'internal',
      })
    ).status,
  ).toBe(403)
  const groupId = crypto.randomUUID()
  await db
    .prepare(insertGroup)
    .bind(groupId, 'manual', 'Manual group', 'internal', null, null, 'active')
    .run()
  const group = { path: '/groups/manual', groupId }
  expect(await groupChange(owner, group, 'rename', { name: 'Renamed group' })).toContain('Renamed group')
  expect((await owner.post(group.path, { action: 'delete', groupId })).status).toBe(303)
  expect((await owner.request(group.path)).status).toBe(404)
})
