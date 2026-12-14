import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, configuredEnv, expectEntryBody, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const omitted = { MANAGE_NAVIGATION: undefined, PUBLIC_GALLERY_LAYOUT: undefined, THEME: undefined }
const content = '<h1>Synthetic layout document</h1>'
const cover = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+uoAAAAASUVORK5CYII='

it('renders independent layouts without changing navigation or public results', async () => {
  const initial = runtime({ ...omitted, PUBLIC_INDEX: 'true' })
  const idp = mockProvider()
  const owner = await idp.signedIn(initial, admin)
  const reader = await idp.signedIn(initial, 'layout-reader')
  const call = forgeTools(initial, await apiAccess(owner))
  for (const slug of ['layout-one', 'layout-two']) {
    expect(
      await call('publish', {
        slug,
        title: slug,
        tags: ['layout'],
        mode: 'replace',
        files: [
          { path: 'index.html', content },
          { path: 'og.png', encoding: 'base64', content: cover },
        ],
        audience: { internalAccess: 'reader' },
      }),
    ).toMatchObject({ revision: 1 })
    expect(await call('set_visibility', { slug, visibility: 'public' })).toEqual({ visibility: 'public' })
  }
  const ownerHeaders = { Cookie: owner.cookieHeader() }
  const readerHeaders = { Cookie: reader.cookieHeader() }
  let originalOrder: string[] = []
  for (const [navigation, gallery] of [
    [undefined, undefined],
    ['topbar', undefined],
    ['sidebar', 'uniform'],
    ['topbar', 'uniform'],
  ] as const) {
    const send = runtime({
      ...omitted,
      PUBLIC_INDEX: 'true',
      MANAGE_NAVIGATION: navigation,
      PUBLIC_GALLERY_LAYOUT: gallery,
    })
    const response = await send('/artefacts/layout-two', { headers: ownerHeaders })
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page.includes('forge-shell--topbar')).toBe(navigation === 'topbar')
    expect(page.includes('forge-tray__sections')).toBe(navigation !== 'topbar')
    const drawer = /<details class="forge-drawer">(.*?)<\/details>/s.exec(page)?.[1] ?? ''
    expect(drawer).toContain('href="/artefacts"')
    expect(drawer).toContain('href="/admin/members"')
    expect(drawer).toContain('action="/artefacts"')
    expect(drawer).toContain('forge-account__trigger')
    expect(drawer).toContain('action="/logout"')
    expect(page).toContain('href="/view/layout-two"')

    const result = await send(`${read}/?q=layout&tag=layout`)
    expect(result.status).toBe(200)
    const grid = await result.text()
    const links = [...grid.matchAll(/<a class="forge-gallery__card" href="([^"]+)"/g)].map(
      (match) => match[1],
    )
    if (!originalOrder.length) originalOrder = links
    expect(links).toEqual(originalOrder)
    expect(links).toHaveLength(2)
    expect(links).toContain(`${read}/a/layout-one/`)
    expect(links).toContain(`${read}/a/layout-two/`)
    expect(grid.includes('forge-gallery__read')).toBe(gallery !== 'uniform')
    expect(grid).toContain('name="q"')
    expect(grid).toContain('name="tag"')
  }

  const alternative = runtime({
    ...omitted,
    PUBLIC_INDEX: 'true',
    MANAGE_NAVIGATION: 'topbar',
    PUBLIC_GALLERY_LAYOUT: 'uniform',
  })
  const restricted = await alternative('/artefacts/layout-two', { headers: readerHeaders })
  expect(restricted.status).toBe(200)
  const restrictedPage = await restricted.text()
  expect(restrictedPage).toContain('href="/artefacts"')
  expect(restrictedPage).not.toContain('href="/admin/members"')
  const roomResponse = await alternative('/view/layout-two?_forge_room=1', { headers: readerHeaders })
  expect(roomResponse.status).toBe(200)
  const room = await roomResponse.text()
  expect(room).not.toContain('forge-shell--topbar')
  expect(room).toContain('forge-tray__sections')
  expect(room).toContain('forge-room__panel')
  expect(room).toContain(`${read}/_forge/guest/layout-two/`)

  for (const query of ['', '?q=layout&tag=layout&view=list']) {
    const response = await alternative(`${read}/${query}`)
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).not.toContain('forge-gallery__read')
    for (const link of originalOrder) expect(page).toContain(`href="${link}"`)
    if (query) expect(page).toContain('forge-gallery--list')
  }
  const off = await runtime({ ...omitted, PUBLIC_INDEX: 'false', PUBLIC_GALLERY_LAYOUT: 'uniform' })(
    `${read}/`,
  )
  expect(off.status).toBe(200)
  const landing = await off.text()
  expect(landing).not.toContain('forge-gallery__card')
  expect(landing).toContain('/artefacts')
  const published = await alternative(`${read}/a/layout-two/`)
  expect(published.status).toBe(200)
  expectEntryBody(await published.text(), content)
})

it('uses defaults on omission and rejects invalid settings at startup', async () => {
  const defaults = { manageNavigation: 'sidebar', publicGalleryLayout: 'featured' }
  expect(configuration(configuredEnv(omitted))).toMatchObject(defaults)
  expect(configuration(configuredEnv({ ...omitted, MANAGE_NAVIGATION: 'topbar' }))).toMatchObject({
    ...defaults,
    manageNavigation: 'topbar',
  })
  expect(configuration(configuredEnv({ ...omitted, PUBLIC_GALLERY_LAYOUT: 'uniform' }))).toMatchObject({
    ...defaults,
    publicGalleryLayout: 'uniform',
  })
  expect(configuration(configuredEnv(omitted))).toMatchObject(defaults)
  for (const [name, values] of [
    ['MANAGE_NAVIGATION', ['Sidebar', '', 'uniform', 1, true, null]],
    ['PUBLIC_GALLERY_LAYOUT', ['Uniform', '', 'topbar', 1, false, null]],
  ] as const) {
    for (const value of values) {
      const send = runtime({ ...omitted, [name]: value })
      expect((await send('/login')).status, `${name}: ${String(value)}`).toBe(503)
      expect((await send(`${read}/`)).status, `${name}: ${String(value)}`).toBe(503)
    }
  }
})
