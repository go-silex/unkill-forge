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
    kind: null,
    status: 'active',
    synced: false,
    binding: null,
  })
  expect(first.nextCursor).toEqual(expect.any(String))
  expect(await call('list_groups', { query: 'workshop', cursor: first.nextCursor })).toEqual({
    groups: [
      {
        slug: 'collection-50',
        name: 'Shared workshop',
        affiliation: 'internal',
        kind: null,
        status: 'active',
        synced: false,
        binding: null,
      },
    ],
  })
  expect(await call('list_groups', { query: 'collection-50' })).toEqual({
    groups: [
      {
        slug: 'collection-50',
        name: 'Shared workshop',
        affiliation: 'internal',
        kind: null,
        status: 'active',
        synced: false,
        binding: null,
      },
    ],
  })
})

it('resolves exact binding dimensions and binds cursors to normalized filters', async () => {
  const fixture = await groupFixture()
  const internal = await addMember(fixture, 'metadata-browser', 'internal')
  const call = forgeTools(fixture.send, await apiAccess(internal.browser))
  const at = Date.now()
  const insert =
    db.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, kind, status, created_at)
    VALUES (?, ?, ?, 'internal', ?, ?, ?, ?)`)
  const binding = db.prepare(`INSERT INTO group_bindings
    (group_id, source_id, external_type, external_id, last_synced_at) VALUES (?, ?, ?, ?, ?)`)
  const statements: D1PreparedStatement[] = []
  for (let n = 0; n < 53; n++) {
    const id = crypto.randomUUID()
    const source = n === 52 ? 'other-source' : 'directory-one'
    const type = n === 51 ? 'client' : 'unit'
    const externalId = `key-${n}`
    statements.push(
      insert.bind(
        id,
        `metadata-${String(n).padStart(2, '0')}`,
        'Metadata group',
        source,
        'team',
        n === 49 ? 'archived' : 'active',
        at,
      ),
    )
    statements.push(binding.bind(id, source, type, externalId, at))
  }
  const legacy = crypto.randomUUID()
  statements.push(
    insert.bind(legacy, 'metadata-legacy', 'Metadata legacy', 'directory-one', null, 'active', at),
  )
  await db.batch(statements)

  const filters = {
    query: ' metadata ',
    kind: 'team',
    source: 'directory-one',
    externalType: 'unit',
    status: 'all',
  }
  const first = await call('list_groups', filters)
  expect(first.groups).toHaveLength(50)
  expect(first.groups[0]).toMatchObject({
    slug: 'metadata-00',
    kind: 'team',
    status: 'active',
    synced: true,
    binding: { source: 'directory-one', externalType: 'unit', externalId: 'key-0' },
  })
  expect(first.groups[49]).toMatchObject({ slug: 'metadata-49', status: 'archived' })
  expect(
    (await call('list_groups', { ...filters, query: 'metadata', cursor: first.nextCursor })).groups,
  ).toMatchObject([{ slug: 'metadata-50' }])
  for (const changed of [
    { query: 'different' },
    { kind: 'unit' },
    { status: 'active' },
    { source: 'other-source' },
    { externalType: 'client' },
    { externalId: 'key-0' },
  ]) {
    expect(await call('list_groups', { ...filters, ...changed, cursor: first.nextCursor })).toMatchObject({
      error: 'invalid_input',
    })
  }

  expect((await call('list_groups', { query: 'metadata', status: 'archived' })).groups).toMatchObject([
    { slug: 'metadata-49', status: 'archived' },
  ])
  expect((await call('list_groups', { query: 'metadata-49' })).groups).toEqual([])
  expect(
    (await call('list_groups', { externalId: 'key-51', source: 'directory-one', externalType: 'client' }))
      .groups,
  ).toMatchObject([{ slug: 'metadata-51', binding: { externalType: 'client', externalId: 'key-51' } }])
  expect((await call('list_groups', { externalId: 'key-51', source: 'other-source' })).groups).toEqual([])
  expect((await call('list_groups', { externalId: 'key-51', externalType: 'unit' })).groups).toEqual([])
  expect((await call('list_groups', { query: 'metadata-legacy' })).groups).toMatchObject([
    { slug: 'metadata-legacy', synced: false, binding: null },
  ])
  expect((await call('list_groups', { query: 'metadata-legacy', source: 'directory-one' })).groups).toEqual(
    [],
  )
})

it('denies list_groups to an external manager authenticated via OAuth', async () => {
  const fixture = await groupFixture()
  const group = await createGroup(fixture.owner, 'supplier', 'Supplier team')
  const manager = await addMember(fixture, 'supplier-manager')
  await groupChange(fixture.owner, group, 'add-manager', { memberId: manager.id })
  const accessToken = await oauthAccess(fixture.send, manager.browser)
  const call = forgeTools(fixture.send, accessToken)
  expect(await call('whoami')).toMatchObject({ member: { id: manager.id, affiliation: 'external' } })
  const denied = await call('list_groups', { query: 'supplier', status: 'all', source: 'directory-one' })
  expect(denied).toMatchObject({ error: 'forbidden' })
  expect(denied).not.toHaveProperty('groups')
})
