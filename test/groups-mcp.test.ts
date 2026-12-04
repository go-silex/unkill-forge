import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }

it('filters and paginates group metadata for a non-admin internal MCP caller', async () => {
  const fixture = await groupFixture()
  await createGroup(fixture.owner, 'unrelated', 'Separate group')
  const internal = await addMember(fixture, 'group-browser', 'internal')
  const call = forgeTools(fixture.send, await apiAccess(internal.browser))
  const ownerId = (await forgeTools(fixture.send, await apiAccess(fixture.owner))('whoami')).member.id
  const slugs = Array.from({ length: 51 }, (_, n) => `collection-${String(n).padStart(2, '0')}`)
  const seed = db.prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
  const at = Date.now()
  await db.batch(
    slugs
      .toReversed()
      .map((slug) =>
        seed.bind(
          crypto.randomUUID(),
          slug,
          slug === 'collection-50' ? 'Shared workshop' : 'Workshop team',
          slug === 'collection-00' ? 'external' : 'internal',
          ownerId,
          at,
        ),
      ),
  )

  const first = await call('list_groups', { query: 'workshop' })
  expect(first.groups.map((group: { slug: string }) => group.slug)).toEqual(slugs.slice(0, 50))
  expect(first.groups[0]).toEqual({
    slug: 'collection-00',
    name: 'Workshop team',
    affiliation: 'external',
    synced: false,
  })
  expect(first.nextCursor).toEqual(expect.any(String))
  expect(await call('list_groups', { query: 'workshop', cursor: first.nextCursor })).toEqual({
    groups: [{ slug: 'collection-50', name: 'Shared workshop', affiliation: 'internal', synced: false }],
  })
  expect(await call('list_groups', { query: 'collection-50' })).toEqual({
    groups: [{ slug: 'collection-50', name: 'Shared workshop', affiliation: 'internal', synced: false }],
  })
})

it('denies list_groups to an external manager authenticated via OAuth', async () => {
  const fixture = await groupFixture()
  const group = await createGroup(fixture.owner, 'supplier', 'Supplier team')
  const manager = await addMember(fixture, 'supplier-manager')
  await groupChange(fixture.owner, group, 'add-manager', { memberId: manager.id })
  const accessToken = await oauthAccess(fixture.send, manager.browser)
  const call = forgeTools(fixture.send, accessToken)
  expect(await call('whoami')).toMatchObject({ member: { id: manager.id, affiliation: 'external' } })
  const denied = await call('list_groups', { query: 'supplier' })
  expect(denied).toMatchObject({ error: 'forbidden' })
  expect(denied).not.toHaveProperty('groups')
})
