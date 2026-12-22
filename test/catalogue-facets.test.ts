import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration, type Env } from '../src/config'
import type { Member } from '../src/core'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { catalogueFacets } from '../src/core/catalogue-facets'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, page } from './groups-helpers'
import { configuredEnv, manage, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const facets = JSON.stringify([
  { prefix: 'client-', label: { en: 'Client', fr: 'Client' } },
  { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
])
const files = [{ path: 'index.html', content: 'fixture' }]
const slugs = (html: string) =>
  Array.from(html.matchAll(/href="\/artefacts\/([^/"?]+)"/g), ([, slug]) => slug).sort()

async function coreFor(email: string, configured = true) {
  const member = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?')
    .bind(email)
    .first<Member>()
  const environment = configuredEnv(configured ? { CATALOGUE_FACETS: facets } : {})
  const config = configuration(environment)
  if (!member || !config) throw new Error('Expected authenticated member and configuration')
  return { member, core: { env: environment, config } }
}

it('filters by every facet and visible group, without exposing hidden or deleted values', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  const { owner, send } = fixture
  const group = await createGroup(owner, 'partners', 'Partner team')
  await createGroup(owner, 'secret-team', 'Secret team')
  const reader = await addMember(fixture, 'facet-reader', 'internal')
  const guest = await addMember(fixture, 'facet-guest')
  const manager = await addMember(fixture, 'facet-manager')
  for (const member of [guest, manager]) {
    await groupChange(owner, group, 'add-member', { memberId: member.id })
  }
  await groupChange(owner, group, 'add-manager', { memberId: manager.id })
  const own = forgeTools(send, await apiAccess(owner))
  const publish = async (
    slug: string,
    tags: string[],
    grant: string | null,
    internalAccess: 'none' | 'reader',
  ) => {
    expect(
      await own('publish', {
        slug,
        files,
        mode: 'replace',
        expectedRevision: 0,
        tags,
        audience: { internalAccess, groups: grant ? [{ group: grant, access: 'reader' }] : [] },
      }),
    ).toMatchObject({ revision: 1 })
  }
  await publish('complete', ['client-acme', 'type-report', 'legacy'], 'partners', 'reader')
  await publish('missing-type', ['client-acme'], 'partners', 'reader')
  await publish('missing-client', ['type-report'], 'partners', 'reader')
  await publish('missing-group', ['client-acme', 'type-report'], null, 'reader')
  await publish('hidden-document', ['client-secret', 'type-secret'], 'secret-team', 'none')
  await publish('deleted-document', ['client-deleted', 'type-deleted'], 'partners', 'reader')
  await db.prepare("UPDATE artefacts SET deleted_at = 1 WHERE slug = 'deleted-document'").run()

  const { core, member } = await coreFor('facet-reader@example.com')
  expect(await catalogueFacets(core, { actor: member, groups: null })).toEqual({
    families: [
      { prefix: 'client-', label: 'Client', values: [{ tag: 'client-acme', count: 3 }] },
      { prefix: 'type-', label: 'Type', values: [{ tag: 'type-report', count: 3 }] },
    ],
    groups: [{ slug: 'partners', name: 'Partner team', kind: null, count: 3 }],
  })
  const query = 'view=list&facet=client-acme&facet=type-report&group=partners'
  const html = await page(reader.browser, `/artefacts?${query}`)
  expect(slugs(html)).toEqual(['complete'])
  expect(html).toContain('client-acme')
  expect(html).toContain('type-report')
  expect(html).toContain('Partner team')
  expect(html).not.toContain('formaction="/groups"')
  expect(html).not.toMatch(/client-secret|type-secret|client-deleted|type-deleted|Secret team/)
  const viewReturn = /name="return" value="([^"]+)"/.exec(html)?.[1]?.replaceAll('&amp;', '&')
  if (!viewReturn) throw new Error('Expected view-switch return URL')
  const viewParams = new URL(viewReturn, manage).searchParams
  expect(viewParams.getAll('facet')).toEqual(['client-acme', 'type-report'])
  expect(viewParams.get('group')).toBe('partners')
  expect(slugs(await page(reader.browser, '/artefacts?tag=legacy&view=list'))).toEqual(['complete'])
  const promoted = await page(reader.browser, '/artefacts?tag=client-acme&sort=title&view=list')
  expect(slugs(promoted)).toEqual(['complete', 'missing-group', 'missing-type'])
  expect(promoted).toMatch(/<option value="client-acme" selected="">/)
  const promotedReturn = /name="return" value="([^"]+)"/.exec(promoted)?.[1]?.replaceAll('&amp;', '&')
  if (!promotedReturn) throw new Error('Expected promoted view-switch URL')
  const promotedParams = new URL(promotedReturn, manage).searchParams
  expect(promotedParams.getAll('facet')).toEqual(['client-acme'])
  expect(promotedParams.has('tag')).toBe(false)
  const clear = /href="([^"]+)">Clear filters<\/a>/.exec(promoted)?.[1]?.replaceAll('&amp;', '&')
  if (!clear) throw new Error('Expected clear filters link')
  const clearUrl = new URL(clear, manage)
  expect(clearUrl.pathname).toBe('/artefacts')
  expect([...clearUrl.searchParams.entries()]).toEqual([
    ['sort', 'title'],
    ['view', 'list'],
  ])
  expect((await reader.browser.request('/artefacts?tag=client-acme&facet=client-other')).status).toBe(400)
  expect(slugs(await page(reader.browser, '/artefacts?facet=client-unknown&view=list'))).toEqual([])
  expect(slugs(await page(reader.browser, '/artefacts?group=unknown-team&view=list'))).toEqual([])
  expect((await page(reader.browser, '/artefacts?tag=legacy')).match(/name="tag"/)).not.toBeNull()

  const readerTool = forgeTools(send, await apiAccess(reader.browser))
  expect(
    (
      await readerTool('list_artefacts', { tags: ['client-acme', 'type-report'], group: 'partners' })
    ).artefacts.map((a: { slug: string }) => a.slug),
  ).toEqual(['complete'])
  expect(
    (
      await readerTool('list_artefacts', { tag: 'legacy', tags: ['client-acme', 'client-acme'] })
    ).artefacts.map((a: { slug: string }) => a.slug),
  ).toEqual(['complete'])
  expect((await readerTool('list_artefacts', { tags: ['client-acme', 'type-secret'] })).artefacts).toEqual([])
  const guestTool = forgeTools(send, await oauthAccess(send, guest.browser))
  const managerTool = forgeTools(send, await oauthAccess(send, manager.browser))
  expect((await guestTool('list_artefacts', { group: 'partners' })).artefacts).toEqual([])
  expect(
    (await managerTool('list_artefacts', { group: 'partners' })).artefacts
      .map((a: { slug: string }) => a.slug)
      .sort(),
  ).toEqual(['complete', 'missing-client', 'missing-type'])
  expect((await managerTool('list_artefacts', { group: 'secret-team' })).artefacts).toEqual([])
  const guestPage = await page(guest.browser, '/artefacts')
  expect(guestPage).not.toMatch(/Partner team|Secret team/)
  const managerPage = await page(manager.browser, '/artefacts')
  expect(managerPage).toContain('Partner team')
  expect(managerPage).not.toContain('Secret team')
})

it('preserves filters in Manage continuations and binds both Manage and MCP cursors', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  await createGroup(fixture.owner, 'partners', 'Partner team')
  const call = forgeTools(fixture.send, await apiAccess(fixture.owner))
  expect(
    await call('publish', {
      slug: 'seed',
      files,
      mode: 'replace',
      expectedRevision: 0,
      tags: ['client-acme', 'type-report'],
      audience: { internalAccess: 'none', groups: [{ group: 'partners', access: 'reader' }] },
    }),
  ).toMatchObject({ revision: 1 })
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 51)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at)
      SELECT printf('10000000-0000-4000-8000-%012d', i), printf('item-%03d', i), 'Weekly report',
        visibility, internal_access, current_revision, created_by, created_at, updated_at + i
      FROM artefacts, n WHERE slug = 'seed'`),
    db.prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'client-acme' FROM artefacts WHERE slug LIKE 'item-%'",
    ),
    db.prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'type-report' FROM artefacts WHERE slug LIKE 'item-%'",
    ),
    db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      SELECT a.id, g.group_id, g.access, g.granted_by, g.granted_at FROM artefacts a, artefact_grants g
      JOIN artefacts seed ON seed.id = g.artefact_id WHERE a.slug LIKE 'item-%' AND seed.slug = 'seed'`),
  ])
  const params = new URLSearchParams(
    'q=weekly&sort=title&view=list&facet=client-acme&facet=type-report&group=partners',
  )
  const first = await page(fixture.owner, `/artefacts?${params}`)
  expect(slugs(first)).toHaveLength(50)
  const href = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(first)?.[1]?.replaceAll('&amp;', '&')
  if (!href) throw new Error('Expected Manage continuation')
  const next = new URL(href, manage)
  expect(next.searchParams.getAll('facet')).toEqual(['client-acme', 'type-report'])
  for (const key of ['q', 'sort', 'view', 'group']) expect(next.searchParams.get(key)).toBe(params.get(key))
  expect(slugs(await page(fixture.owner, next))).toEqual(['item-051'])
  for (const [key, value] of [
    ['group', 'other'],
    ['facet', 'client-other'],
  ] as const) {
    const changed = new URL(next)
    changed.searchParams.set(key, value)
    expect((await fixture.owner.request(changed)).status).toBe(400)
  }
  const input = { query: 'weekly', tags: ['client-acme', 'type-report'], group: 'partners' }
  const result = await call('list_artefacts', input)
  expect(result.artefacts).toHaveLength(50)
  expect(result.nextCursor).toEqual(expect.any(String))
  expect((await call('list_artefacts', { ...input, cursor: result.nextCursor })).artefacts).toHaveLength(1)
  for (const change of [{ group: 'other' }, { tags: ['client-other', 'type-report'] }]) {
    expect(await call('list_artefacts', { ...input, ...change, cursor: result.nextCursor })).toMatchObject({
      error: 'invalid_input',
    })
  }
})

it('allows a retained exact tag with all ten families and recovers when cleared', async () => {
  const families = Array.from({ length: 10 }, (_, i) => ({
    prefix: `tag${i}-`,
    label: { en: `F${i}`, fr: `F${i}` },
  }))
  const { owner, send } = await groupFixture({ CATALOGUE_FACETS: JSON.stringify(families) })
  const call = forgeTools(send, await apiAccess(owner))
  const tags = families.map(({ prefix }) => `${prefix}value`)
  const input = { files, mode: 'replace', expectedRevision: 0 }
  await call('publish', { ...input, slug: 'full', tags })
  await call('publish', { ...input, slug: 'old', tags: ['legacy'] })
  const query = `/artefacts?view=list&facet=${tags.join('&facet=')}`
  expect(slugs(await page(owner, `${query}&tag=legacy`))).toEqual([])
  expect(slugs(await page(owner, query))).toEqual(['full'])
  expect(slugs(await page(owner, '/artefacts?view=list&tag=legacy'))).toEqual(['old'])
})

it('rejects malformed or repeated selections', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  for (const query of [
    'facet=client-acme&facet=client-other',
    'facet=client-',
    'facet=not-configured',
    'facet=client-%20bad',
    'group=bad%20group',
    'group=partners&group=partners',
  ])
    expect((await fixture.owner.request(`/artefacts?${query}`)).status).toBe(400)
  const call = forgeTools(fixture.send, await apiAccess(fixture.owner))
  for (const args of [
    { tags: ['bad tag'] },
    { group: 'bad group' },
    { tags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) },
  ]) {
    expect(await call('list_artefacts', args)).toMatchObject({ error: 'invalid_input' })
  }
})

it('keeps free-form tag filtering without families and accepts independent group filters', async () => {
  const unconfigured = await groupFixture()
  const { core, member } = await coreFor('owner@example.com', false)
  expect(await catalogueFacets(core, { actor: member, groups: null })).toEqual({ families: [], groups: [] })
  const html = await page(unconfigured.owner, '/artefacts?tag=legacy')
  expect(html).toContain('name="tag"')
  expect(html).not.toContain('name="facet"')
  expect((await unconfigured.owner.request('/artefacts?facet=client-acme')).status).toBe(400)
  expect(slugs(await page(unconfigured.owner, '/artefacts?group=partners&view=list'))).toEqual([])
  expect((await searchArtefacts(core, member, new URLSearchParams('tag=legacy'))).tag).toBe('legacy')
  const unconfiguredTool = forgeTools(unconfigured.send, await apiAccess(unconfigured.owner))
  expect(
    await unconfiguredTool('list_artefacts', { tags: ['client-acme'], group: 'partners' }),
  ).toMatchObject({
    artefacts: [],
  })
})

it('keeps facet choices at 1000 and 1001 readable items while only showing complete counts', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets, LOCALE: 'en' })
  await createGroup(fixture.owner, 'partners', 'Partner team')
  const call = forgeTools(fixture.send, await apiAccess(fixture.owner))
  expect(
    await call('publish', {
      slug: 'seed',
      files,
      mode: 'replace',
      expectedRevision: 0,
      tags: ['client-acme'],
      audience: { internalAccess: 'none', groups: [{ group: 'partners', access: 'reader' }] },
    }),
  ).toMatchObject({ revision: 1 })
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at, deleted_at)
      SELECT printf('20000000-0000-4000-8000-%012d', i), printf('bulk-%04d', i), 'Bulk',
        visibility, internal_access, current_revision, created_by, created_at, updated_at, CASE WHEN i = 1000 THEN 1 END
      FROM artefacts, n WHERE slug = 'seed'`),
    db.prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'client-acme' FROM artefacts WHERE slug LIKE 'bulk-%'",
    ),
    db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      SELECT a.id, g.group_id, g.access, g.granted_by, g.granted_at FROM artefacts a, artefact_grants g
      JOIN artefacts seed ON seed.id = g.artefact_id WHERE a.slug LIKE 'bulk-%' AND seed.slug = 'seed'`),
  ])
  const { core, member } = await coreFor('owner@example.com')
  expect((await catalogueCounts(core, member))?.all).toBe(1000)
  const options = await catalogueFacets(core, { actor: member, groups: null })
  expect(options.families[0].values).toEqual([{ tag: 'client-acme', count: 1000 }])
  expect(options.groups).toEqual([{ slug: 'partners', name: 'Partner team', kind: null, count: 1000 }])
  const atLimit = await page(fixture.owner, '/artefacts')
  expect(atLimit).toMatch(/<option value="client-acme"[^>]*>acme \(1,000\)<\/option>/)
  expect(atLimit).toMatch(/<option value="partners"[^>]*>Partner team \(1,000\)<\/option>/)
  await db.prepare("UPDATE artefacts SET deleted_at = NULL WHERE slug = 'bulk-1000'").run()
  expect(await catalogueCounts(core, member)).toBeNull()
  const overLimit = await page(fixture.owner, '/artefacts')
  expect(overLimit).toMatch(/<option value="client-acme"[^>]*>acme<\/option>/)
  expect(overLimit).toMatch(/<option value="partners"[^>]*>Partner team<\/option>/)
})
