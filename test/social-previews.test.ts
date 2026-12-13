import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import { generateCovers } from '../src/core/generated-covers'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, configuredEnv, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const short = 'https://short.forge.example'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+uoAAAAASUVORK5CYII='
const pngBytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0))
const html =
  '<!doctype html><html><head><title>Quarterly report</title><meta name="description" content="A synthetic report"></head><body>Report body</body></html>'
const whatsapp = 'WhatsApp/2.24.20.89 A'
const twitter = 'Twitterbot/1.0'
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9])

async function fixture() {
  const overrides = { PUBLIC_INDEX: 'false', SHORT_ORIGIN: short }
  const send = runtime(overrides)
  const env = configuredEnv(overrides)
  const config = configuration(env)
  if (!config) throw new Error('Expected valid test configuration')
  const owner = await mockProvider().signedIn(send, admin)
  const tools = forgeTools(send, await apiAccess(owner))
  const call = async (name: string, args: object) => {
    const result = await tools(name, args)
    expect(result.error, name).toBeUndefined()
    return result
  }
  return { send, call, generate: () => generateCovers({ env, config }, async () => jpeg, Date.now()) }
}

function metadata(html: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map<string, string>()
    for (const match of tag.matchAll(/([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4])
    }
    const key = attributes.get('property') ?? attributes.get('name')
    const value = attributes.get('content')
    if (key && value !== undefined) result.set(key.toLowerCase(), value.replaceAll('&amp;', '&'))
  }
  return result
}

it('serves current public card metadata and the exact supplied cover to preview fetchers', async () => {
  const { send, call } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  await call('set_visibility', { slug: 'report', visibility: 'public' })
  for (const agent of [whatsapp, twitter]) {
    const response = await send(`${read}/a/report/?utm_source=tracking`, { headers: { 'User-Agent': agent } })
    expect(response.status).toBe(200)
    const tags = metadata(await response.text())
    expect(tags.get('og:title')).toBe('Quarterly report')
    expect(tags.get('og:description')).toBe('A synthetic report')
    expect(tags.get('og:type')).toBe('website')
    expect(tags.get('og:url')).toBe(`${read}/a/report/`)
    expect(tags.get('twitter:card')).toBe('summary_large_image')
    const image = tags.get('og:image')
    expect(image).toBeDefined()
    expect(new URL(image as string).origin).toBe(read)
    expect(tags.get('twitter:image')).toBe(image)
    const cover = await send(image as string)
    expect(cover.status).toBe(200)
    expect(cover.headers.get('content-type')).toBe('image/png')
    expect(cover.headers.get('cache-control')).toContain('no-store')
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(pngBytes)
    const head = await send(image as string, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('image/png')
    expect(head.headers.get('content-length')).toBe(String(pngBytes.byteLength))
    expect(head.headers.get('cache-control')).toContain('no-store')
    expect((await head.arrayBuffer()).byteLength).toBe(0)
  }
})

it('retains the author’s platform-specific card copy and selects the image from Forge', async () => {
  const { send, call } = await fixture()
  const content = `<head><meta property="og:title" content="Long headline">
    <meta property="og:description" content="Long summary">
    <meta name="twitter:title" content="Short headline">
    <meta name="twitter:description" content="Short summary">
    <meta name="twitter:image" content="https://elsewhere.example/cover.png"></head>`
  await call('publish', { slug: 'news', mode: 'replace', files: [{ path: 'index.html', content }] })
  const { url } = await call('create_share_link', { slug: 'news' })
  const tags = metadata(await (await send(url, { headers: { 'User-Agent': twitter } })).text())
  expect(tags.get('og:title')).toBe('Long headline')
  expect(tags.get('og:description')).toBe('Long summary')
  expect(tags.get('twitter:title')).toBe('Short headline')
  expect(tags.get('twitter:description')).toBe('Short summary')
  expect(tags.has('twitter:image')).toBe(false)
})

it('still returns a card and current cover for markup the strict parser rejects', async () => {
  const { send, call } = await fixture()
  const content = '<title>Partial</title><select><template><textarea>Ambiguous</textarea></template></select>'
  await call('publish', {
    slug: 'fallback-report',
    mode: 'replace',
    files: [
      { path: 'index.html', content },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  const { url } = await call('create_share_link', { slug: 'fallback-report' })
  const response = await send(url, { headers: { 'User-Agent': whatsapp } })
  expect(response.status).toBe(200)
  const tags = metadata(await response.text())
  expect(tags.get('og:title')).toBe('fallback report')
  expect(tags.get('twitter:card')).toBe('summary_large_image')
  expect(new Uint8Array(await (await send(tags.get('og:image') as string)).arrayBuffer())).toEqual(pngBytes)
  expect(await (await send(url)).text()).toBe(content)
})

it('leaves normal navigations, WhatsApp webviews and range responses byte-exact', async () => {
  const { send, call } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  await call('set_visibility', { slug: 'report', visibility: 'public' })
  const url = `${read}/a/report/`
  for (const agent of [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/2.24.20.89',
  ]) {
    const response = await send(url, { headers: { 'User-Agent': agent, Accept: 'text/html' } })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(html)
  }
  for (const agent of [whatsapp, twitter]) {
    const response = await send(url, { headers: { 'User-Agent': agent, Range: 'bytes=0-19' } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe(`bytes 0-19/${html.length}`)
    expect(await response.text()).toBe(html.slice(0, 20))
  }
})

it('follows short redirects to private cards and isolates independently revocable share images', async () => {
  const { send, call } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  const first = await call('create_share_link', { slug: 'report' })
  const second = await call('create_share_link', { slug: 'report' })
  const firstUrl = first.url as string
  const secondUrl = second.url as string
  const firstKey = new URL(firstUrl).pathname.split('/')[3]
  const secondKey = new URL(secondUrl).pathname.split('/')[3]
  const canonical = await send(`${read}/a/report/`, { headers: { 'User-Agent': whatsapp } })
  expect(canonical.status).toBe(401)
  expect(await canonical.text()).not.toContain('Quarterly report')
  await call('create_short_link', { target: firstUrl, code: 'report' })
  const redirect = await send(`${short}/report?utm_source=campaign`, {
    headers: { 'User-Agent': whatsapp },
    redirect: 'manual',
  })
  expect(redirect.status).toBe(302)
  const target = redirect.headers.get('location')
  expect(target).toBe(`${firstUrl}?utm_source=campaign`)
  const page = await send(target as string, { headers: { 'User-Agent': whatsapp } })
  expect(page.status).toBe(200)
  const firstTags = metadata(await page.text())
  expect(firstTags.get('og:title')).toBe('Quarterly report')
  expect(firstTags.get('og:description')).toBe('A synthetic report')
  expect(firstTags.get('og:type')).toBe('website')
  expect(firstTags.get('og:url')).toBe(firstUrl)
  expect(firstTags.get('twitter:card')).toBe('summary_large_image')
  const firstImage = firstTags.get('og:image') as string
  expect(new URL(firstImage).origin).toBe(read)
  expect(firstTags.get('twitter:image')).toBe(firstImage)
  expect(firstImage).not.toContain(firstKey)
  expect(firstImage).not.toContain(secondKey)
  const secondTags = metadata(await (await send(secondUrl, { headers: { 'User-Agent': twitter } })).text())
  const secondImage = secondTags.get('og:image') as string
  expect(secondImage).not.toBe(firstImage)
  expect(secondImage).not.toContain(firstKey)
  expect(secondImage).not.toContain(secondKey)
  for (const image of [firstImage, secondImage]) {
    const cover = await send(image)
    expect(cover.status).toBe(200)
    expect(cover.headers.get('cache-control')).toContain('no-store')
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(pngBytes)
    const head = await send(image, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(pngBytes.byteLength))
    expect(head.headers.get('cache-control')).toContain('no-store')
    expect((await head.arrayBuffer()).byteLength).toBe(0)
  }
  const wrongImage = firstImage.slice(0, -1) + (firstImage.endsWith('a') ? 'b' : 'a')
  expect((await send(wrongImage)).status).toBe(404)
  expect(
    (await send(firstUrl, { method: 'HEAD', headers: { 'User-Agent': whatsapp } })).headers.get(
      'Cache-Control',
    ),
  ).toContain('no-store')
  await call('revoke_share_link', { id: first.id })
  expect((await send(firstImage)).status).toBe(404)
  expect((await send(firstImage, { method: 'HEAD' })).status).toBe(404)
  expect((await send(secondImage)).status).toBe(200)
  expect((await send(firstUrl, { headers: { 'User-Agent': whatsapp } })).status).not.toBe(200)
})

it('invalidates public image URLs on unpublishing, deletion and revision replacement', async () => {
  const { send, call } = await fixture()
  async function publish(revision?: number) {
    await call('publish', {
      slug: 'report',
      mode: 'replace',
      expectedRevision: revision,
      files: [
        { path: 'index.html', content: html },
        { path: 'og.png', content: png, encoding: 'base64' },
      ],
    })
  }
  async function imageUrl() {
    const response = await send(`${read}/a/report/`, { headers: { 'User-Agent': twitter } })
    const image = metadata(await response.text()).get('og:image')
    expect(image).toBeDefined()
    return image as string
  }
  await publish()
  await call('set_visibility', { slug: 'report', visibility: 'public' })
  const first = await imageUrl()
  expect((await send(first)).status).toBe(200)
  await call('set_visibility', { slug: 'report', visibility: 'private' })
  expect((await send(first)).status).toBe(404)
  await call('set_visibility', { slug: 'report', visibility: 'public' })
  const republished = await imageUrl()
  expect((await send(republished)).status).toBe(200)
  await publish(1)
  expect((await send(republished)).status).toBe(404)
  const current = await imageUrl()
  expect(current).not.toBe(republished)
  expect((await send(current)).status).toBe(200)
  await call('delete_artefact', { slug: 'report' })
  expect((await send(current)).status).toBe(404)
  expect((await send(current, { method: 'HEAD' })).status).toBe(404)
})

it('invalidates a private share image on head replacement and artefact deletion', async () => {
  const { send, call } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  const share = await call('create_share_link', { slug: 'report' })
  async function imageUrl() {
    const page = await send(share.url as string, { headers: { 'User-Agent': twitter } })
    expect(page.status).toBe(200)
    const image = metadata(await page.text()).get('og:image')
    expect(image).toBeDefined()
    return image as string
  }
  const old = await imageUrl()
  expect((await send(old)).status).toBe(200)
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    expectedRevision: 1,
    files: [{ path: 'index.html', content: html }],
  })
  expect((await send(old)).status).toBe(404)
  const withoutCover = metadata(
    await (await send(share.url as string, { headers: { 'User-Agent': twitter } })).text(),
  )
  expect(withoutCover.get('og:image')).toBeUndefined()
  expect(withoutCover.get('twitter:image')).toBeUndefined()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    expectedRevision: 2,
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  const current = await imageUrl()
  expect((await send(current)).status).toBe(200)
  await call('delete_artefact', { slug: 'report' })
  expect((await send(current)).status).toBe(404)
})

it('reuses a generated JPEG for a non-index HTML entry and omits image tags without a cover', async () => {
  const { send, call, generate } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'docs/report.html', content: html },
      { path: 'og.jpg', content: 'not a JPEG' },
    ],
  })
  await call('set_visibility', { slug: 'report', visibility: 'public' })
  const url = `${read}/a/report/docs/report.html`
  const before = metadata(await (await send(url, { headers: { 'User-Agent': twitter } })).text())
  expect(before.get('og:title')).toBe('Quarterly report')
  expect(before.get('twitter:card')).toBe('summary')
  expect(before.get('og:image')).toBeUndefined()
  expect(before.get('twitter:image')).toBeUndefined()
  await generate()
  const after = metadata(await (await send(url, { headers: { 'User-Agent': twitter } })).text())
  expect(after.get('og:url')).toBe(url)
  const image = after.get('og:image') as string
  expect(new URL(image).origin).toBe(read)
  expect(after.get('twitter:image')).toBe(image)
  const response = await send(image)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/jpeg')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpeg)
  await call('set_visibility', { slug: 'report', visibility: 'private' })
  const share = await call('create_share_link', { slug: 'report' })
  const sharedEntry = await send(share.url, { headers: { 'User-Agent': whatsapp } })
  expect(sharedEntry.status).toBe(302)
  const sharedCard = await send(new URL(sharedEntry.headers.get('Location') as string, share.url), {
    headers: { 'User-Agent': whatsapp },
  })
  const sharedImage = metadata(await sharedCard.text()).get('og:image') as string
  expect(sharedImage).not.toBe(image)
  expect(new Uint8Array(await (await send(sharedImage)).arrayBuffer())).toEqual(jpeg)
  await call('revoke_share_link', { id: share.id })
  expect((await send(sharedImage)).status).toBe(404)
})

it('does not use a private catalogue title or mix a subpage with the entry cover', async () => {
  const { send, call } = await fixture()
  const subpage = '<title>Another page</title>'
  await call('publish', {
    slug: 'public-report',
    title: 'Internal name',
    mode: 'replace',
    files: [
      { path: 'index.html', content: '<h1>Body only</h1>' },
      { path: 'details.html', content: subpage },
    ],
  })
  const { url } = await call('create_share_link', { slug: 'public-report' })
  const headers = { 'User-Agent': 'facebookexternalhit/1.1' }
  const card = await (await send(url, { headers })).text()
  expect(metadata(card).get('og:title')).toBe('public report')
  expect(card).not.toContain('Internal name')
  expect(card).not.toContain('Body only')
  expect(await (await send(new URL('details.html', url), { headers })).text()).toBe(subpage)
})
