import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, expectEntryBody, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const hooks = {
  tagFilter: '.forge-catalogue-controls .forge-tag-filter',
  catalogueTitle: '.forge-catalogue-title',
  catalogueView: '.forge-catalogue-views [aria-pressed="true"]',
  currentRevision: '.forge-detail__current',
  access: '.forge-detail__access',
  roomPanel: '.forge-room__panel',
  galleryTitle: '.forge-panel--gallery .forge-gallery__title',
  galleryView: '.forge-views [aria-current="page"]',
} as const
const css = Object.values(hooks)
  .map((selector) => `${selector} { outline: 1px solid red; }`)
  .join('\n')
const theme = {
  fetch(request: Request) {
    return new URL(request.url).pathname === '/theme.css'
      ? new Response(css, { headers: { 'content-type': 'text/css' } })
      : new Response(null, { status: 404 })
  },
}

// Query actual response elements using the same selectors a theme author uses.
async function elements(response: Response, selectors: readonly string[]) {
  expect(response.status).toBe(200)
  const found: Record<string, Record<string, string>[]> = {}
  const rewriter = new HTMLRewriter()
  for (const selector of selectors) {
    found[selector] = []
    rewriter.on(selector, {
      element(element) {
        found[selector].push(Object.fromEntries(element.attributes))
      },
    })
  }
  await rewriter.transform(response).text()
  return found
}

const stylesheet = 'link[rel="stylesheet"]'
async function page(response: Response, selectors: readonly string[], themed: boolean) {
  const found = await elements(response, [stylesheet, ...selectors])
  expect(found[stylesheet].map((link) => link.href)).toEqual([
    '/style.css',
    ...(themed ? ['/_theme/theme.css'] : []),
  ])
  return found
}

it.each([false, true])('exposes usable theme hooks on Forge pages (theme: %s)', async (themed) => {
  const send = runtime({ PUBLIC_INDEX: 'true', ...(themed ? { THEME: theme } : {}) })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const reader = await idp.signedIn(send, 'theme-reader')
  const call = forgeTools(send, await apiAccess(owner))
  const content = '<h1>Synthetic published artefact</h1>'
  for (const [slug, title, tags, visibility] of [
    ['theme-report', 'Theme report', ['release'], 'public'],
    ['theme-private', 'Theme private', ['release'], 'private'],
    ['theme-other-tag', 'Theme other tag', ['other'], 'public'],
    ['unrelated', 'Unrelated', ['release'], 'public'],
  ] as const) {
    expect(
      await call('publish', {
        slug,
        title,
        tags,
        mode: 'replace',
        files: [{ path: 'index.html', content }],
        audience: { internalAccess: 'reader' },
      }),
    ).toMatchObject({ revision: 1 })
    if (visibility === 'public') {
      expect(await call('set_visibility', { slug, visibility })).toEqual({ visibility: 'public' })
    }
  }
  if (themed) {
    const response = await send('/_theme/theme.css')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(css)
  }

  const filters = 'q=theme&visibility=public&tag=release'
  const list = await page(
    await owner.request(`/artefacts?${filters}&view=list`),
    [
      hooks.tagFilter,
      '.forge-catalogue-controls input[name="q"]',
      '.forge-catalogue-controls select[name="visibility"] option[selected]',
      hooks.catalogueTitle,
      '.forge-catalogue-action a',
      hooks.catalogueView,
    ],
    themed,
  )
  expect(list[hooks.tagFilter]).toMatchObject([{ name: 'tag', value: 'release', type: 'text' }])
  expect(list['.forge-catalogue-controls input[name="q"]']).toMatchObject([{ value: 'theme' }])
  expect(list['.forge-catalogue-controls select[name="visibility"] option[selected]']).toMatchObject([
    { value: 'public' },
  ])
  expect(list[hooks.catalogueTitle]).toMatchObject([{ href: '/artefacts/theme-report' }])
  expect(list['.forge-catalogue-action a']).toMatchObject([{ href: '/view/theme-report' }])
  expect(list[hooks.catalogueView]).toMatchObject([{ name: 'view', value: 'list', type: 'submit' }])

  const grid = await page(
    await owner.request(`/artefacts?${filters}&view=grid`),
    [
      hooks.tagFilter,
      hooks.catalogueView,
      '.forge-gallery__card',
      '.forge-gallery__detail .forge-catalogue-meta',
    ],
    themed,
  )
  expect(grid[hooks.tagFilter]).toMatchObject([{ name: 'tag', value: 'release' }])
  expect(grid[hooks.catalogueView]).toMatchObject([{ name: 'view', value: 'grid', type: 'submit' }])
  expect(grid['.forge-gallery__card']).toMatchObject([{ href: '/artefacts/theme-report' }])
  expect(grid['.forge-gallery__detail .forge-catalogue-meta']).toHaveLength(1)

  for (const view of ['grid', 'list'] as const) {
    const gallery = await page(
      await send(`${read}/?q=theme&tag=release&view=${view}`),
      [
        hooks.galleryTitle,
        hooks.galleryView,
        '.forge-panel--gallery .forge-gallery__card',
        '.forge-public-search select.forge-tag-filter',
      ],
      themed,
    )
    expect(gallery[hooks.galleryTitle]).toHaveLength(1)
    expect(gallery['.forge-public-search select.forge-tag-filter']).toMatchObject([{ name: 'tag' }])
    expect(gallery[hooks.galleryView]).toHaveLength(1)
    const active = new URL(gallery[hooks.galleryView][0].href.replaceAll('&amp;', '&'), read)
    expect(active.searchParams.get('view') ?? 'grid').toBe(view)
    expect(active.searchParams.get('q')).toBe('theme')
    expect(active.searchParams.get('tag')).toBe('release')
    expect(gallery['.forge-panel--gallery .forge-gallery__card']).toMatchObject([
      { href: `${read}/a/theme-report/` },
    ])
  }

  const detailSelectors = [
    hooks.currentRevision,
    '.forge-detail__aside',
    hooks.access,
    `${hooks.access} select[name="visibility"] option[selected]`,
    `${hooks.access} button[name="action"][value="access"]`,
    'a[href="/view/theme-report"]',
  ]
  const manager = await page(await owner.request('/artefacts/theme-report'), detailSelectors, themed)
  expect(manager[hooks.currentRevision]).toHaveLength(1)
  expect(manager['.forge-detail__aside']).toHaveLength(1)
  expect(manager[hooks.access]).toHaveLength(1)
  expect(manager[`${hooks.access} select[name="visibility"] option[selected]`]).toMatchObject([
    { value: 'public' },
  ])
  expect(manager[`${hooks.access} button[name="action"][value="access"]`]).toHaveLength(1)
  expect(manager['a[href="/view/theme-report"]']).toHaveLength(1)
  const readerDetail = await page(await reader.request('/artefacts/theme-report'), detailSelectors, themed)
  expect(readerDetail[hooks.currentRevision]).toHaveLength(1)
  expect(readerDetail['.forge-detail__aside']).toHaveLength(0)
  expect(readerDetail[hooks.access]).toHaveLength(0)
  expect(readerDetail[`${hooks.access} button[name="action"][value="access"]`]).toHaveLength(0)
  expect(readerDetail['a[href="/view/theme-report"]']).toHaveLength(1)

  const room = await page(
    await reader.request('/view/theme-report?_forge_room=1'),
    [hooks.roomPanel, '.forge-room__panel .forge-comments__composer textarea', '.forge-room__frame'],
    themed,
  )
  expect(room[hooks.roomPanel]).toHaveLength(1)
  expect(room['.forge-room__panel .forge-comments__composer textarea']).toMatchObject([{ name: 'body' }])
  expect(room['.forge-room__frame']).toMatchObject([{ src: `${read}/_forge/guest/theme-report/` }])

  const published = await send(`${read}/a/theme-report/`)
  expect(published.status).toBe(200)
  expectEntryBody(await published.text(), content)
})
