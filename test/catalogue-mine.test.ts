import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration, type Env } from '../src/config'
import type { Member } from '../src/core'
import { searchArtefacts } from '../src/core/catalogue'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, groupFixture, page } from './groups-helpers'
import { configuredEnv, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const facets = JSON.stringify([{ prefix: 'client-', label: { en: 'Client', fr: 'Client' } }])

async function member(id: string) {
  const row = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = ?')
    .bind(id)
    .first<Member>()
  if (!row) throw new Error('Missing fixture member')
  return row
}

function core(database: D1Database = db) {
  const environment = { ...configuredEnv({ CATALOGUE_FACETS: facets }), DB: database }
  const config = configuration(environment)
  if (!config) throw new Error('Missing fixture configuration')
  return { env: environment, config }
}

async function slugs(memberId: string, query: string) {
  const { artefacts } = await searchArtefacts(core(), await member(memberId), new URLSearchParams(query))
  return artefacts.map(({ slug }) => slug)
}

// One published document, then copies of it owned by `ownerId`, older as their number grows.
async function seed(fixture: Awaited<ReturnType<typeof groupFixture>>, ownerId: string, count: number) {
  const call = forgeTools(fixture.send, await apiAccess(fixture.owner))
  expect(
    await call('publish', {
      slug: 'seed',
      files: [{ path: 'index.html', content: 'Synthetic seed' }],
      mode: 'replace',
      expectedRevision: 0,
      audience: { internalAccess: 'reader', groups: [] },
    }),
  ).toMatchObject({ revision: 1 })
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at, owner_id)
      SELECT printf('10000000-0000-4000-8000-%012d', i), printf('item-%04d', i), printf('Report %04d', i),
      visibility, internal_access, current_revision, created_by, created_at, updated_at - i, ?1
      FROM artefacts, n WHERE slug = 'seed'`)
    .bind(ownerId, count)
    .run()
}

it('lists what the person owns, combined with every other filter, and follows a transfer', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  const alice = await addMember(fixture, 'mine-alice', 'internal')
  const bob = await addMember(fixture, 'mine-bob', 'internal')
  const guest = await addMember(fixture, 'mine-guest')
  await seed(fixture, alice.id, 4)
  await db.batch([
    db.prepare("UPDATE artefacts SET visibility = 'public' WHERE slug = 'item-0002'"),
    db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'item-0003'"),
    db.prepare("UPDATE artefacts SET deleted_at = 1 WHERE slug = 'item-0004'"),
    db.prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'client-acme' FROM artefacts WHERE slug IN ('item-0001', 'item-0002', 'seed')",
    ),
    db
      .prepare(
        "INSERT INTO artefact_favourites (member_id, artefact_id) SELECT ?, id FROM artefacts WHERE slug IN ('item-0002', 'item-0003', 'seed')",
      )
      .bind(alice.id),
  ])

  expect(await slugs(alice.id, 'mine=1')).toEqual(['item-0001', 'item-0002', 'item-0003'])
  expect(await slugs(alice.id, 'mine=1&sort=title&facet=client-acme')).toEqual(['item-0001', 'item-0002'])
  expect(await slugs(alice.id, 'mine=1&favourites=1')).toEqual(['item-0002', 'item-0003'])
  expect(await slugs(alice.id, 'mine=1&favourites=1&facet=client-acme&q=report')).toEqual(['item-0002'])
  expect(await slugs(bob.id, 'mine=1')).toEqual([])

  const html = await page(alice.browser, '/artefacts?mine=1&view=list')
  expect(html).toContain('<title>My documents')
  expect(html).toMatch(/href="\/artefacts\?mine=1" aria-current="page"/)
  expect(html).not.toMatch(/href="\/artefacts" aria-current/)
  expect(await page(bob.browser, '/artefacts?mine=1')).toContain('You do not own any document yet')
  expect(await page(guest.browser, '/artefacts')).not.toMatch(/mine=1|name="mine"|first-publish/)

  const path = '/artefacts/item-0001'
  const transferred = await alice.browser.post(path, {
    action: 'transfer',
    artefactId: '10000000-0000-4000-8000-000000000001',
    expectedOwnerId: alice.id,
    newOwnerId: bob.id,
  })
  expect(transferred.status).toBe(303)
  expect(await slugs(alice.id, 'mine=1')).toEqual(['item-0002', 'item-0003'])
  expect(await slugs(bob.id, 'mine=1')).toEqual(['item-0001'])

  // An owner who became external keeps the documents they own only where they can still read them.
  await db
    .prepare("UPDATE members SET affiliation = 'external', role = 'viewer' WHERE id = ?")
    .bind(alice.id)
    .run()
  expect(await slugs(alice.id, 'mine=1')).toEqual(['item-0002'])
  expect((await page(alice.browser, '/artefacts?mine=1')).match(/aria-current="page"/g)).toHaveLength(2)

  for (const query of ['mine=0', 'mine=', 'mine=1&mine=1'])
    expect((await bob.browser.request(`/artefacts?${query}`)).status).toBe(400)
})

// The database, counting the rows its statements read.
function counting() {
  const count = { read: 0 }
  const measured = new Proxy(db, {
    get(target, key) {
      if (key !== 'prepare') return Reflect.get(target, key).bind(target)
      return (sql: string) => {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          new Proxy(statement, {
            get(inner, name) {
              if (name === 'bind') return (...args: unknown[]) => wrap(inner.bind(...args))
              if (name === 'all')
                return async () => {
                  const result = await inner.all()
                  count.read += result.meta.rows_read
                  return result
                }
              return Reflect.get(inner, name).bind(inner)
            },
          })
        return wrap(target.prepare(sql))
      }
    },
  })
  return { count, measured }
}

it.each(['recent', 'title'])(
  'pages %s documents of one owner without reading the rest of the catalogue',
  async (sort) => {
    const fixture = await groupFixture()
    const alice = await addMember(fixture, 'mine-pages', 'internal')
    await seed(fixture, alice.id, 1_500)
    const actor = await member(alice.id)
    const { count, measured } = counting()
    const params = new URLSearchParams({ mine: '1', sort })
    const first = await searchArtefacts(core(measured), actor, params)
    const second = await searchArtefacts(core(measured), actor, params, undefined, first.nextCursor)
    const seen = [...first.artefacts, ...second.artefacts].map(({ slug }) => slug)
    expect(seen).toEqual(seen.map((_, index) => `item-${String(index + 1).padStart(4, '0')}`))
    expect(first.artefacts.length).toBe(second.artefacts.length)
    expect(count.read).toBeGreaterThan(0)
    // A few rows per listed document, whatever the 1,500 owned.
    expect(count.read).toBeLessThan(seen.length * 10)

    // A continuation belongs to its own filters.
    for (const other of [`sort=${sort}`, `favourites=1&sort=${sort}`, `mine=1&favourites=1&sort=${sort}`])
      await expect(
        searchArtefacts(core(), actor, new URLSearchParams(other), undefined, first.nextCursor),
      ).rejects.toMatchObject({ code: 'invalid_input' })
  },
)

it.each(['recent', 'title'])(
  'reads what one owner has under a rare filter, never the documents of others, by %s',
  async (sort) => {
    const fixture = await groupFixture()
    const alice = await addMember(fixture, 'mine-rare', 'internal')
    const other = await addMember(fixture, 'mine-other', 'internal')
    await seed(fixture, alice.id, 1_500)
    const actor = await member(alice.id)
    const read = async (filters: Record<string, string>) => {
      const { count, measured } = counting()
      const page = await searchArtefacts(core(measured), actor, new URLSearchParams({ sort, ...filters }))
      expect(page.artefacts).toEqual([])
      expect(page.nextCursor).toBeUndefined()
      return count.read
    }
    const alone = await read({ mine: '1', tag: 'rare' })
    await db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at, owner_id)
        SELECT '2' || substr(id, 2), 'other-' || slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at, ?
        FROM artefacts WHERE slug LIKE 'item-%'`)
      .bind(other.id)
      .run()
    // The index seek may touch the next owner's first row to find the end.
    expect(await read({ mine: '1', tag: 'rare' })).toBeLessThanOrEqual(alone + 1)
    expect(alone).toBeGreaterThan(0)
    expect(alone).toBeLessThan(await read({ tag: 'rare' }))
  },
)

it('never tells an owner how many of their documents they can no longer read', async () => {
  const prepared: string[] = []
  const recording = new Proxy(db, {
    get(target, key) {
      if (key !== 'prepare') return Reflect.get(target, key).bind(target)
      return (sql: string) => {
        prepared.push(sql)
        return target.prepare(sql)
      }
    },
  })
  const fixture = await groupFixture({ DB: recording })
  const alice = await addMember(fixture, 'mine-lost', 'internal')
  await seed(fixture, alice.id, 1_001)
  await db
    .prepare('INSERT INTO artefact_favourites SELECT ?1, id FROM artefacts WHERE owner_id = ?1')
    .bind(alice.id)
    .run()
  await db
    .prepare("UPDATE members SET affiliation = 'external', role = 'viewer' WHERE id = ?")
    .bind(alice.id)
    .run()
  const actor = await member(alice.id)
  for (const sort of ['recent', 'title'])
    for (const filters of ['', '&tag=rare', '&favourites=1', '&q=report'])
      expect(
        await searchArtefacts(core(), actor, new URLSearchParams(`mine=1&sort=${sort}${filters}`)),
      ).toMatchObject({
        artefacts: [],
        nextCursor: undefined,
      })

  // The empty page answers from the search alone: it does not walk every saved document again for its text.
  const saved = () => prepared.filter((sql) => sql.includes('FROM artefact_favourites f JOIN artefacts'))
  prepared.length = 0
  expect(await page(alice.browser, '/artefacts?mine=1&favourites=1')).toContain('No results.')
  expect(prepared.length).toBeGreaterThan(0)
  expect(saved()).toEqual([])
  // Favourites alone, narrowed, still asks.
  expect(await page(alice.browser, '/artefacts?favourites=1&q=report')).toContain('No favourites yet')
  expect(saved()).toHaveLength(1)
})
