import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration, type Env } from '../src/config'
import type { Member } from '../src/core'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, page } from './groups-helpers'
import {
  type Browser,
  configuredEnv,
  documentPage,
  location,
  manage,
  navigation,
  read,
  setupStorage,
} from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const facets = JSON.stringify([{ prefix: 'client-', label: { en: 'Client', fr: 'Client' } }])

// Collect attributes through the same CSS selectors used by clients, independent of attribute order.
async function attributes(html: string, selector: string, names: string[]) {
  const found: Record<string, string | null>[] = []
  const rewriter = new HTMLRewriter().on(selector, {
    element(element) {
      found.push(Object.fromEntries(names.map((name) => [name, element.getAttribute(name)])))
    },
  })
  await rewriter.transform(new Response(html)).text()
  return found
}

async function links(html: string, selector: string) {
  return (await attributes(html, selector, ['href'])).map(({ href }) =>
    (href as string).replaceAll('&amp;', '&'),
  )
}

async function member(id: string) {
  const result = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = ?')
    .bind(id)
    .first<Member>()
  if (!result) throw new Error('Missing fixture member')
  return result
}

function core() {
  const environment = configuredEnv({ CATALOGUE_FACETS: facets })
  const config = configuration(environment)
  if (!config) throw new Error('Missing fixture configuration')
  return { env: environment, config }
}

async function postFavourite(browser: Browser, action: 'save' | 'remove', id: string, query?: string) {
  const response = await browser.post('/artefacts', {
    [action]: id,
    ...(query === undefined ? {} : { query }),
  })
  expect(response.status).toBe(303)
  const url = location(response)
  expect(url.pathname).toBe('/artefacts')
  return url
}

it('isolates favourites, combines filters and hides inaccessible saved artefacts', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets, PUBLIC_INDEX: 'true' })
  const group = await createGroup(fixture.owner, 'partners', 'Partners')
  const alice = await addMember(fixture, 'favourite-alice', 'internal')
  const bob = await addMember(fixture, 'favourite-bob')
  await groupChange(fixture.owner, group, 'add-member', { memberId: bob.id })
  const call = forgeTools(fixture.send, await apiAccess(fixture.owner))
  for (const [slug, tags, internalAccess, groups] of [
    ['report-alpha', ['client-acme'], 'reader', [{ group: 'partners', access: 'reader' }]],
    ['report-beta', ['client-other'], 'reader', []],
    ['group-secret', ['client-secret'], 'none', [{ group: 'partners', access: 'reader' }]],
    ['public-sample', [], 'reader', []],
  ] as const) {
    expect(
      await call('publish', {
        slug,
        files: [
          { path: 'index.html', content: `Synthetic ${slug}` },
          {
            path: 'og.png',
            encoding: 'base64',
            content:
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+uoAAAAASUVORK5CYII=',
          },
        ],
        mode: 'replace',
        expectedRevision: 0,
        tags,
        audience: { internalAccess, groups },
      }),
    ).toMatchObject({ revision: 1 })
  }
  await db.prepare("UPDATE artefacts SET visibility = 'public' WHERE slug = 'public-sample'").run()
  const id = async (slug: string) => {
    const value = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
    if (!value) throw new Error(`Missing ${slug}`)
    return value
  }
  const alpha = await id('report-alpha')
  const beta = await id('report-beta')
  const secret = await id('group-secret')
  const publicId = await id('public-sample')
  const query = 'q=report&facet=client-acme&group=partners&favourites=1&sort=title&view=list'

  const empty = await page(alice.browser, '/artefacts?favourites=1&view=list')
  expect(empty).toContain('No favourites yet')
  const redirect = await postFavourite(alice.browser, 'save', alpha, query)
  for (const [key, value] of new URLSearchParams(query)) expect(redirect.searchParams.get(key)).toBe(value)
  await postFavourite(alice.browser, 'save', alpha)
  await postFavourite(alice.browser, 'save', publicId)
  await postFavourite(bob.browser, 'save', secret)

  for (const view of ['list', 'grid']) {
    const html = await page(alice.browser, `/artefacts?view=${view}`)
    const buttons = await attributes(html, `[data-artefact-id="${alpha}"] .forge-favourite`, [
      'name',
      'value',
      'aria-pressed',
      'form',
      'type',
    ])
    expect(buttons).toEqual([
      expect.objectContaining({
        name: 'remove',
        value: alpha,
        'aria-pressed': 'true',
        form: 'forge-favourite-form',
        type: 'submit',
      }),
    ])
    expect(
      await attributes(html, `[data-artefact-id="${beta}"] .forge-favourite`, ['name', 'aria-pressed']),
    ).toEqual([expect.objectContaining({ name: 'save', 'aria-pressed': 'false' })])
    expect(await attributes(html, '#forge-favourite-form input[name="query"]', ['value'])).toHaveLength(1)
  }
  const selected = await page(alice.browser, `/artefacts?${query}`)
  expect(await links(selected, '[data-artefact-id] a[href$="?panel=details"]')).toEqual([
    '/view/report-alpha?panel=details',
  ])
  expect(await links(selected, '.forge-catalogue-title')).toEqual(['/view/report-alpha'])
  expect(selected).not.toContain('report-beta')
  expect(
    await attributes(selected, '.forge-catalogue-controls input[name="favourites"]', ['value', 'checked']),
  ).toEqual([expect.objectContaining({ value: '1', checked: '' })])
  const reset = await links(selected, '.forge-catalogue-summary > a')
  expect(reset).toHaveLength(1)
  const resetUrl = new URL(reset[0], manage)
  expect(resetUrl.pathname).toBe('/artefacts')
  expect([...resetUrl.searchParams.entries()].sort()).toEqual([
    ['sort', 'title'],
    ['view', 'list'],
  ])
  const unmatched = await page(alice.browser, '/artefacts?favourites=1&q=never-matches&sort=title&view=list')
  expect(unmatched).not.toContain('No favourites yet')
  expect(await links(unmatched, '.forge-empty a')).toHaveLength(1)
  const emptyReset = new URL((await links(unmatched, '.forge-empty a'))[0], manage)
  expect([...emptyReset.searchParams.entries()].sort()).toEqual([
    ['sort', 'title'],
    ['view', 'list'],
  ])
  const bobPage = await page(bob.browser, '/artefacts?favourites=1&view=list')
  expect(bobPage).toContain('src="/_forge/preview/group-secret"')
  const bobGrid = await page(bob.browser, '/artefacts?favourites=1&view=grid')
  const [room] = await links(bobPage, '.forge-catalogue-title')
  expect(room).toBe('/view/group-secret')
  expect(await links(bobGrid, '.forge-gallery__card')).toEqual([room])
  const openRoom = () => bob.browser.request(`${room}?_forge_room=1`, { headers: navigation })
  const opened = await openRoom()
  expect(opened.status).toBe(200)
  expect(await opened.text()).toContain('id="forge-room-panel-details"')
  const preview = () =>
    bob.browser.request('/_forge/preview/group-secret', {
      headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'image' },
    })
  expect((await preview()).status).toBe(200)
  expect(bobPage).not.toContain('report-alpha')
  const aliceBefore = await searchArtefacts(
    core(),
    await member(alice.id),
    new URLSearchParams('favourites=1'),
  )
  expect(aliceBefore.artefacts.map((item) => item.id).sort()).toEqual([alpha, publicId].sort())

  await postFavourite(alice.browser, 'remove', alpha)
  await postFavourite(alice.browser, 'remove', alpha)
  expect(
    (
      await searchArtefacts(core(), await member(alice.id), new URLSearchParams('favourites=1'))
    ).artefacts.map((item) => item.id),
  ).toEqual([publicId])
  expect(
    (await searchArtefacts(core(), await member(bob.id), new URLSearchParams('favourites=1'))).artefacts.map(
      (item) => item.id,
    ),
  ).toEqual([secret])
  await postFavourite(alice.browser, 'save', alpha)
  await db.prepare("UPDATE artefacts SET slug = 'report-renamed' WHERE id = ?").bind(alpha).run()
  expect(
    (
      await searchArtefacts(core(), await member(alice.id), new URLSearchParams('favourites=1'))
    ).artefacts.map((item) => item.slug),
  ).toContain('report-renamed')
  await db.prepare('UPDATE artefacts SET deleted_at = 1 WHERE id = ?').bind(alpha).run()
  expect(
    (
      await searchArtefacts(core(), await member(alice.id), new URLSearchParams('favourites=1'))
    ).artefacts.map((item) => item.id),
  ).not.toContain(alpha)
  await db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(alpha).run()
  expect(
    (
      await searchArtefacts(core(), await member(alice.id), new URLSearchParams('favourites=1'))
    ).artefacts.map((item) => item.id),
  ).toContain(alpha)

  const before = await catalogueCounts(core(), await member(bob.id))
  await groupChange(fixture.owner, group, 'remove-member', { memberId: bob.id })
  const after = await catalogueCounts(core(), await member(bob.id))
  expect(after?.all).toBe(1)
  expect(before?.all).toBe(3)
  const hidden = await page(bob.browser, '/artefacts?favourites=1&view=list')
  expect(hidden).toContain('No favourites yet')
  expect(hidden).not.toMatch(/group-secret|client-secret/)
  expect((await preview()).status).toBe(404)
  // A catalogue loaded before the change still links to the room, which now refuses.
  const denied = await openRoom()
  expect(denied.status).toBe(404)
  expect(await denied.text()).not.toContain('group-secret')
  expect((await bob.browser.request(documentPage('group-secret'))).status).toBe(404)
  expect(await page(bob.browser, '/artefacts?favourites=1&q=report')).toContain('No favourites yet')
  expect((await bob.browser.post('/artefacts', { save: secret })).status).toBe(404)
  await groupChange(fixture.owner, group, 'add-member', { memberId: bob.id })
  expect(await page(bob.browser, '/artefacts?favourites=1&view=list')).toContain('group-secret')

  const publicHtml = await (await fixture.send(`${read}/`)).text()
  expect(publicHtml).toContain('public-sample')
  expect(publicHtml).not.toMatch(/class="forge-favourite"|name="favourites"|group-secret|report-renamed/)
})

it('rejects malformed state changes and favourite filters', async () => {
  const fixture = await groupFixture()
  const malformed: Record<string, string>[] = [
    {},
    { save: 'bad' },
    { save: crypto.randomUUID(), remove: crypto.randomUUID() },
    { save: crypto.randomUUID(), actor: crypto.randomUUID() },
    { save: crypto.randomUUID(), return: 'https://outside.example/' },
  ]
  for (const values of malformed) expect((await fixture.owner.post('/artefacts', values)).status).toBe(400)
  expect((await fixture.owner.post('/artefacts', { save: crypto.randomUUID() })).status).toBe(404)
  for (const query of ['favourites=0', 'favourites=true', 'favourites=', 'favourites=1&favourites=1']) {
    expect((await fixture.owner.request(`/artefacts?${query}`)).status).toBe(400)
  }
})

it('paginates favourites before limiting and binds continuations to the filter', async () => {
  const fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  const alice = await addMember(fixture, 'favourite-pages', 'internal')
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
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 110)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at)
      SELECT printf('10000000-0000-4000-8000-%012d', i), printf('item-%03d', i), 'Weekly report',
      visibility, internal_access, current_revision, created_by, created_at, updated_at + i
      FROM artefacts, n WHERE slug = 'seed'`),
    db.prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'client-acme' FROM artefacts WHERE slug LIKE 'item-%'",
    ),
    db
      .prepare(`INSERT INTO artefact_favourites (member_id, artefact_id)
      SELECT ?, id FROM artefacts WHERE slug LIKE 'item-%' AND CAST(substr(slug, 6) AS INTEGER) % 2 = 0`)
      .bind(alice.id),
  ])
  const params = new URLSearchParams('favourites=1&q=weekly&facet=client-acme&sort=title&view=list')
  const result = await searchArtefacts(core(), await member(alice.id), params)
  expect(result.artefacts.map((item) => item.slug)).toEqual(
    Array.from({ length: 50 }, (_, i) => `item-${String((i + 1) * 2).padStart(3, '0')}`),
  )
  expect(result.artefacts.every((item) => item.favourite)).toBe(true)
  if (!result.nextCursor) throw new Error('Expected favourites continuation')
  const next = await searchArtefacts(core(), await member(alice.id), params, undefined, result.nextCursor)
  expect(next.artefacts.map((item) => item.slug)).toEqual([
    'item-102',
    'item-104',
    'item-106',
    'item-108',
    'item-110',
  ])
  const mismatch = new URLSearchParams(params)
  mismatch.delete('favourites')
  await expect(
    searchArtefacts(core(), await member(alice.id), mismatch, undefined, result.nextCursor),
  ).rejects.toMatchObject({ code: 'invalid_input' })
  const firstHtml = await page(alice.browser, `/artefacts?${params}`)
  const hrefs = await links(firstHtml, 'a[href*="cursor="]')
  expect(hrefs).toHaveLength(1)
  const nextUrl = new URL(hrefs[0], manage)
  expect(nextUrl.searchParams.get('favourites')).toBe('1')
  expect(nextUrl.searchParams.get('facet')).toBe('client-acme')
  const nextHtml = await page(alice.browser, nextUrl)
  expect(await links(nextHtml, '.forge-catalogue-title')).toContain('/view/item-110')
  expect(await links(nextHtml, '.forge-catalogue-action a')).toContain('/view/item-110?panel=details')
  nextUrl.searchParams.delete('favourites')
  expect((await alice.browser.request(nextUrl)).status).toBe(400)
})
