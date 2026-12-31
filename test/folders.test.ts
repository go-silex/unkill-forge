import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, page } from './groups-helpers'
import { type Browser, manage, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const families = JSON.stringify([
  { prefix: 'client-', label: { en: 'Clients', fr: 'Clients' }, folders: true },
  { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
])
const png = 'iVBORw0KGgoAAAANBw=='

const decoded = (value: string) => value.replaceAll('&amp;', '&')
const slugs = (html: string) =>
  [...new Set(Array.from(html.matchAll(/href="\/view\/([^/"?#]+)"/g), ([, slug]) => slug))].sort()
const cards = (html: string) =>
  Array.from(html.matchAll(/<a class="forge-folder" href="([^"]+)">(.*?)<\/a>/gs), ([, href, card]) => ({
    href: decoded(href),
    text: Array.from(
      card.matchAll(/<span class="forge-folder__(?:name|count)">([^<]*)/g),
      ([, text]) => text,
    ).join(' '),
    cover: /src="([^"]+)"/.exec(card)?.[1],
  }))
// The sidebar is rendered twice: for a wide window and for a phone.
const sidebar = (html: string) =>
  Array.from(
    (/<div class="forge-nav__folders".*?<\/div>/s.exec(html)?.[0] ?? '').matchAll(
      /<a [^>]*href="([^"]+)"[^>]*>/g,
    ),
    ([tag, href]) => (tag.includes('aria-current') ? `${decoded(href)} current` : decoded(href)),
  )
const heading = (html: string) => /<h1 class="forge-title"><span><span>([^<]*)/.exec(html)?.[1]

async function library() {
  const fixture = await groupFixture({ CATALOGUE_FACETS: families })
  const { owner, send } = fixture
  const partners = await createGroup(owner, 'partners', 'Partner team')
  const guest = await addMember(fixture, 'folder-guest')
  await groupChange(owner, partners, 'add-member', { memberId: guest.id })
  const colleague = await addMember(fixture, 'folder-colleague', 'internal')
  const call = forgeTools(send, await apiAccess(owner))
  let updatedAt = 1000
  const publish = async (slug: string, tags: string[], shared = false, cover = false) => {
    const files = [{ path: 'index.html', content: 'fixture' }]
    expect(
      await call('publish', {
        slug,
        title: slug,
        files: cover ? [...files, { path: 'og.png', content: png, encoding: 'base64' }] : files,
        mode: 'replace',
        expectedRevision: 0,
        tags,
        audience: {
          internalAccess: 'reader',
          groups: shared ? [{ group: 'partners', access: 'reader' }] : [],
        },
      }),
    ).toMatchObject({ revision: 1 })
    await db.prepare('UPDATE artefacts SET updated_at = ? WHERE slug = ?').bind(++updatedAt, slug).run()
  }
  return { fixture, call, publish, owner, guest: guest.browser, colleague: colleague.browser }
}

it('shows each person the folders, counts and covers of the documents they can read', async () => {
  const { publish, guest, colleague } = await library()
  await publish('acme-shared', ['client-acme', 'type-report'], true, true)
  await publish('acme-internal', ['client-acme'], false, true)
  await publish('beta-internal', ['client-beta'])
  await publish('gone', ['client-gone'], true)
  await publish('binned', ['client-binned'], true)
  await publish('loose-internal', ['type-report'])
  await db.batch([
    db.prepare("UPDATE artefacts SET archived_at = 1 WHERE slug = 'gone'"),
    db.prepare("UPDATE artefacts SET deleted_at = 1 WHERE slug = 'binned'"),
  ])

  const team = await page(colleague, '/artefacts')
  expect(cards(team)).toEqual([
    {
      href: '/artefacts?facet=client-acme',
      text: 'acme 2 documents',
      cover: '/_forge/preview/acme-internal',
    },
    { href: '/artefacts?facet=client-beta', text: 'beta 1 document', cover: undefined },
    { href: '/artefacts?unfiled=1', text: 'Unfiled 1 document', cover: undefined },
  ])
  expect(team).toContain('Recent documents')
  expect(slugs(team)).toEqual(['acme-internal', 'acme-shared', 'beta-internal', 'loose-internal'])
  const everywhere = ['/artefacts?facet=client-acme', '/artefacts?facet=client-beta', '/artefacts?unfiled=1']
  expect(sidebar(team)).toEqual(everywhere)
  // Every catalogue page lists them; no other page reads documents for its sidebar.
  expect(sidebar(await page(colleague, '/artefacts?favourites=1'))).toEqual(everywhere)
  expect(sidebar(await page(colleague, '/connect'))).toEqual([])

  const external = await page(guest, '/artefacts')
  expect(cards(external)).toEqual([
    { href: '/artefacts?facet=client-acme', text: 'acme 1 document', cover: '/_forge/preview/acme-shared' },
  ])
  expect(sidebar(external)).toEqual(['/artefacts?facet=client-acme'])
  // A hidden, archived or missing folder answers the same way, and only repeats the address.
  const [hidden, archived, missing] = await Promise.all(
    ['client-beta', 'client-gone', 'client-none'].map(async (tag) =>
      (await page(guest, `/artefacts?facet=${tag}`)).replaceAll(tag, 'TAG'),
    ),
  )
  expect(heading(hidden)).toBe('Unavailable folder')
  expect(hidden).toContain('This folder is empty')
  expect([archived, missing]).toEqual([hidden, hidden])
})

it('keeps the folder while its other filters, search, sort and views apply', async () => {
  const { publish, colleague } = await library()
  await publish('acme-brief', ['client-acme', 'type-brief'])
  await publish('acme-report', ['client-acme', 'type-report'])
  await publish('beta-report', ['client-beta', 'type-report'])
  await publish('loose-report', ['type-report'])

  const folder = await page(colleague, '/artefacts?facet=client-acme')
  expect(heading(folder)).toBe('acme')
  expect(folder).toContain('<title>acme · ')
  expect(cards(folder)).toEqual([])
  expect(folder).toMatch(/<a class="forge-page-link" href="\/artefacts">\s*All folders/)
  expect(folder).toContain('<input type="hidden" name="facet" value="client-acme"/>')
  expect(folder.match(/<select class="forge-tag-filter" name="facet">/g)).toHaveLength(1)
  expect(sidebar(folder)[0]).toBe('/artefacts?facet=client-acme current')
  // An old address that names the tag opens the same folder.
  expect(heading(await page(colleague, '/artefacts?tag=client-acme'))).toBe('acme')

  for (const [place, current, all, name] of [
    ['facet=client-acme', '/artefacts?facet=client-acme current', ['acme-brief', 'acme-report'], 'acme'],
    ['unfiled=1', '/artefacts?unfiled=1 current', ['loose-report'], 'Unfiled'],
  ] as const) {
    for (const view of ['list', 'grid'])
      expect(slugs(await page(colleague, `/artefacts?${place}&view=${view}`))).toEqual(all)
    const titles = (html: string) =>
      Array.from(html.matchAll(/class="forge-catalogue-title" href="\/view\/([^"]+)"/g), ([, slug]) => slug)
    expect(titles(await page(colleague, `/artefacts?${place}&view=list&sort=title`))).toEqual(all)
    expect(titles(await page(colleague, `/artefacts?${place}&view=list`))).toEqual(all.toReversed())
    const narrowed = await page(colleague, `/artefacts?${place}&facet=type-report&q=report&sort=title&mine=1`)
    expect(heading(narrowed)).toBe(name)
    expect(sidebar(narrowed)).toContain(current)
    expect(slugs(narrowed)).toEqual([])
    expect(slugs(await page(colleague, `/artefacts?${place}&facet=type-report&q=report&sort=title`))).toEqual(
      all.filter((slug) => slug.endsWith('report')),
    )
    // Clearing the filters stays in the folder.
    const clear = /href="([^"]+)">Clear filters<\/a>/.exec(narrowed)?.[1]
    expect(new URL(decoded(clear ?? ''), manage).searchParams.toString()).toBe(`sort=title&${place}`)
  }
  for (const query of ['unfiled=1&facet=client-acme', 'unfiled=2', 'unfiled=1&unfiled=1'])
    expect((await colleague.request(`/artefacts?${query}`)).status).toBe(400)
})

it('pages through unfiled documents and binds the continuation to them', async () => {
  const { publish, owner } = await library()
  await publish('filed', ['client-acme'])
  await publish('loose', ['type-report'])
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 51)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at)
      SELECT printf('10000000-0000-4000-8000-%012d', i), printf('item-%03d', i), 'Loose',
        visibility, internal_access, current_revision, created_by, created_at, updated_at - i
      FROM artefacts, n WHERE slug = 'loose'`)
    .run()
  const next = (html: string) => {
    const href = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(html)?.[1]
    if (!href) throw new Error('Expected a continuation')
    return new URL(decoded(href), manage)
  }
  const first = await page(owner, '/artefacts?unfiled=1')
  const continuation = next(first)
  expect(slugs(await page(owner, continuation))).toEqual(['item-050', 'item-051'])
  expect(slugs(first)).not.toContain('filed')
  continuation.searchParams.delete('unfiled')
  expect((await owner.request(continuation)).status).toBe(400)

  // The second page of the home continues the documents, without the folders again.
  const home = await page(owner, '/artefacts')
  expect(cards(home)).toHaveLength(2)
  expect(cards(await page(owner, next(home)))).toEqual([])
})

it('shows the cover of every folder, however many there are', async () => {
  const { publish, owner } = await library()
  await publish('seed', ['type-report'], false, true)
  const copies = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 205)'
  const id = "printf('30000000-0000-4000-8000-%012d', i)"
  await db.batch([
    db.prepare(`${copies} INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at)
      SELECT ${id}, printf('copy-%03d', i), 'Copy', visibility, internal_access, 1, created_by, created_at, updated_at
      FROM artefacts, n WHERE slug = 'seed'`),
    db.prepare(`${copies} INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
      SELECT ${id}, 1, r.created_by, r.created_at, r.message FROM revisions r, n`),
    db.prepare(`${copies} INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
      SELECT ${id}, 1, f.path, f.sha256, f.size, f.content_type FROM files f, n`),
    db.prepare(
      `${copies} INSERT INTO artefact_tags (artefact_id, tag) SELECT ${id}, printf('client-%03d', i) FROM n`,
    ),
  ])
  const shown = cards(await page(owner, '/artefacts'))
  expect(shown).toHaveLength(206)
  expect(shown.filter(({ cover }) => !cover)).toEqual([])
})

it('never changes who can read a document when it enters or leaves a folder', async () => {
  const { publish, call, guest } = await library()
  await publish('shared', ['client-acme'], true)
  await publish('internal', ['type-report'])
  const readable = async (browser: Browser) => slugs(await page(browser, '/artefacts'))
  expect(await readable(guest)).toEqual(['shared'])
  expect(await call('set_artefact_tags', { slug: 'internal', tags: ['client-acme'] })).not.toHaveProperty(
    'error',
  )
  expect(await call('set_artefact_tags', { slug: 'shared', tags: [] })).not.toHaveProperty('error')
  expect(await readable(guest)).toEqual(['shared'])
  expect(cards(await page(guest, '/artefacts')).map(({ href }) => href)).toEqual(['/artefacts?unfiled=1'])
})

it('changes nothing without a folder family', async () => {
  const { owner, send } = await groupFixture({
    CATALOGUE_FACETS: JSON.stringify([{ prefix: 'client-', label: { en: 'Clients', fr: 'Clients' } }]),
  })
  const call = forgeTools(send, await apiAccess(owner))
  await call('publish', {
    slug: 'plain',
    files: [{ path: 'index.html', content: 'fixture' }],
    mode: 'replace',
    expectedRevision: 0,
    tags: ['client-acme'],
  })
  const html = await page(owner, '/artefacts')
  expect(html).not.toMatch(/<(?:div|section|a) class="forge-(?:folder|nav__folders)|Recent documents|Unfiled/)
  const filtered = await page(owner, '/artefacts?facet=client-acme')
  expect(heading(filtered)).toBe('Documents')
  expect(filtered).toMatch(/<option value="client-acme" selected="">/)
  expect(filtered).not.toContain('All folders')
  expect((await owner.request('/artefacts?unfiled=1')).status).toBe(400)
})
