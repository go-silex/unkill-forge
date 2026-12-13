import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import { generateCovers } from '../src/core/generated-covers'
import { apiAccess, forgeTools, signInToRead } from './audience-fixtures'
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
  return { send, call, owner, generate: () => generateCovers({ env, config }, async () => jpeg, Date.now()) }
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
  const content = `<!doctype html><html><head><title>Original title</title>
    <style>body { color: red }</style><script>window.reportLoaded = true</script>
    <meta property="og:title" content="Long headline">
    <meta property="og:description" content="Long summary">
    <meta name="twitter:title" content="Short headline">
    <meta name="twitter:description" content="Short summary">
    <meta name="twitter:image" content="https://elsewhere.example/cover.png"></head>
    <body><h1>Original article</h1></body></html>`
  await call('publish', { slug: 'news', mode: 'replace', files: [{ path: 'index.html', content }] })
  const { url } = await call('create_share_link', { slug: 'news' })
  const page = await (await send(url, { headers: { 'User-Agent': twitter } })).text()
  const tags = metadata(page)
  expect(page).toContain('<title>Original title</title>')
  expect(page).toContain('<style>body { color: red }</style>')
  expect(page).toContain('<script>window.reportLoaded = true</script>')
  expect(page).toContain('<h1>Original article</h1>')
  for (const key of ['og:title', 'og:description', 'twitter:title', 'twitter:description']) {
    expect(page.match(new RegExp(`<meta\\b[^>]*(?:property|name)=["']${key}["'][^>]*>`, 'gi'))).toHaveLength(
      1,
    )
  }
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
  const page = await response.text()
  const tags = metadata(page)
  expect(page).toContain('<title>Partial</title>')
  expect(page).toContain('<select><template><textarea>Ambiguous</textarea></template></select>')
  expect(tags.get('og:title')).toBe('fallback report')
  expect(tags.get('twitter:card')).toBe('summary_large_image')
  expect(new Uint8Array(await (await send(tags.get('og:image') as string)).arrayBuffer())).toEqual(pngBytes)
  expect(await (await send(url)).text()).toBe(page)
})

it('removes stale head images when malformed body markup forces the fallback without a cover', async () => {
  const { send, call } = await fixture()
  const body = '<select><template><textarea>Ambiguous</textarea></template></select>'
  const content = `<!doctype html><html><head><meta property="og:image" content="https://elsewhere.example/stale.png"></head><body>${body}</body></html>`
  await call('publish', {
    slug: 'fallback-no-cover',
    mode: 'replace',
    files: [{ path: 'index.html', content }],
  })
  const { url } = await call('create_share_link', { slug: 'fallback-no-cover' })
  const response = await send(url)
  expect(response.status).toBe(200)
  const page = await response.text()
  const tags = metadata(page)
  expect(page).toContain(body)
  expect(page).not.toContain('https://elsewhere.example/stale.png')
  expect(tags.get('og:title')).toBe('fallback no cover')
  expect(tags.get('twitter:card')).toBe('summary')
  expect(tags.has('og:image')).toBe(false)
  expect(tags.has('twitter:image')).toBe(false)
})

it.each(['&Tab;', '&#32;', '&#x20;'])(
  'removes stale images after a split %s and a rejected body',
  async (space) => {
    const { send, call } = await fixture()
    const start = '<!doctype html><html><head><title>Before the error</title>'
    const body = '<body><select><template><textarea>Ambiguous</textarea></template></select></body></html>'
    const rest = `${space}<meta property="og:image" content="stale"><meta name="twitter:image" content="old"></head>${body}`
    // Place the midpoint two characters into the reference. The first half alone
    // looks like visible body text; the whole document contains only head whitespace here.
    const content = start.padEnd(rest.length - 4, ' ') + rest
    await call('publish', {
      slug: 'split-reference',
      mode: 'replace',
      files: [{ path: 'index.html', content }],
    })
    const { url } = await call('create_share_link', { slug: 'split-reference' })
    const page = await (await send(url)).text()
    expect(page.endsWith(`${space}</head>${body}`)).toBe(true)
    const tags = metadata(page)
    expect(tags.get('og:title')).toBe('split reference')
    expect(tags.has('og:image')).toBe(false)
    expect(tags.has('twitter:image')).toBe(false)
  },
)

it('preserves social-looking body meta tags with explicit or implicit head closure', async () => {
  const { send, call } = await fixture()
  const body =
    '<main><meta property="og:image" content="body-image"><meta name="twitter:title" content="body-title"><h1>Body content</h1></main>'
  for (const [slug, content] of [
    ['closed-head', `<!doctype html><html><head><title>Page title</title></head>${body}</html>`],
    ['implicit-head', `<!doctype html><html><head><title>Page title</title>${body}</html>`],
  ]) {
    await call('publish', { slug, mode: 'replace', files: [{ path: 'index.html', content }] })
    const { url } = await call('create_share_link', { slug })
    const response = await send(url)
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain(body)
    expect(page).toContain('<title>Page title</title>')
    expect(metadata(page.slice(0, page.indexOf('<main>'))).get('og:title')).toBe('Page title')
  }
})

it('retains the head across HTML space references but stops before real body characters', async () => {
  const { send, call } = await fixture()
  const spaces = ' &#32;&#x20;&#9;&#10;&#12;&#13;&Tab;&NewLine;'
  const body = '&#65;<meta property="og:image" content="body-only"><p>Suite</p>'
  const content = `<!doctype html><html><head>${spaces}<title>Author title</title>${spaces}<meta property="og:image" content="stale">${body}</html>`
  await call('publish', { slug: 'spaces', mode: 'replace', files: [{ path: 'index.html', content }] })
  const { url } = await call('create_share_link', { slug: 'spaces' })
  const page = await (await send(url)).text()
  const head = page.slice(0, page.indexOf(body))
  expect(page.endsWith(`${body}</html>`)).toBe(true)
  expect(head).toContain(`${spaces}<title>Author title</title>${spaces}`)
  expect(metadata(head).get('og:title')).toBe('Author title')
  expect(metadata(head).has('og:image')).toBe(false)
})

it('recognizes entity-encoded social keys and removes image keys without a cover', async () => {
  const { send, call } = await fixture()
  const content = `<!doctype html><html><head><title>Original title</title>
    <meta property="og&#x3A;title" content="Long headline">
    <meta name="twitter&colon;title" content="Short headline">
    <meta property="og&colon;image" content="https://elsewhere.example/og.png">
    <meta name="twitter&#58;image" content="https://elsewhere.example/twitter.png">
    </head><body>Entity test body</body></html>`
  await call('publish', { slug: 'entity-keys', mode: 'replace', files: [{ path: 'index.html', content }] })
  const { url } = await call('create_share_link', { slug: 'entity-keys' })
  const response = await send(url)
  expect(response.status).toBe(200)
  const page = await response.text()
  expect(page).toContain('<body>Entity test body</body>')
  expect(page).toContain('<title>Original title</title>')
  expect(page).not.toContain('https://elsewhere.example/og.png')
  expect(page).not.toContain('https://elsewhere.example/twitter.png')
  const normalized = page.replace(/&#x0*3a;|&#0*58;|&colon;/gi, ':')
  const tags = metadata(normalized)
  expect(tags.get('og:title')).toBe('Long headline')
  expect(tags.get('twitter:title')).toBe('Short headline')
  expect(tags.has('og:image')).toBe(false)
  expect(tags.has('twitter:image')).toBe(false)
  for (const key of ['og:title', 'twitter:title']) {
    expect(
      normalized.match(new RegExp(`<meta\\b[^>]*(?:property|name)=["']${key}["'][^>]*>`, 'gi')),
    ).toHaveLength(1)
  }
})

it('serves the same original document and metadata to browsers, generic scanners and social clients', async () => {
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
  let firstPage: string | undefined
  let firstEtag: string | null = null
  for (const agent of [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    'GenericLinkScanner/1.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/2.24.20.89',
    whatsapp,
    twitter,
  ]) {
    const response = await send(url, { headers: { 'User-Agent': agent, Accept: 'text/html' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('vary')?.toLowerCase() ?? '').not.toContain('user-agent')
    const page = await response.text()
    expect(page).toContain('<title>Quarterly report</title>')
    expect(page).toContain('<body>Report body</body>')
    expect(metadata(page).get('og:title')).toBe('Quarterly report')
    expect(metadata(page).get('twitter:image')).toBe(metadata(page).get('og:image'))
    if (firstPage !== undefined) {
      expect(page).toBe(firstPage)
      expect(response.headers.get('etag')).toBe(firstEtag)
    } else {
      firstPage = page
      firstEtag = response.headers.get('etag')
    }
  }
  expect(firstEtag).toMatch(/^"[^"]+"$/)
  expect(await call('read_file', { slug: 'report', path: 'index.html' })).toMatchObject({ text: html })
})

it('describes the transformed public bytes for HEAD, ranges and If-Range across the streamed boundary', async () => {
  const { send, call } = await fixture()
  const prefix = '<!doctype html><html><head><title>Large report</title></head><body>'
  const content = `${prefix}${'x'.repeat(65536 - prefix.length)}BOUNDARY-TAIL</body></html>`
  await call('publish', { slug: 'large-report', mode: 'replace', files: [{ path: 'index.html', content }] })
  await call('set_visibility', { slug: 'large-report', visibility: 'public' })
  const url = `${read}/a/large-report/`
  const full = await send(url)
  const etag = full.headers.get('etag')
  expect(etag).toMatch(/^"[^"]+"$/)
  const bytes = new Uint8Array(await full.arrayBuffer())
  const page = new TextDecoder().decode(bytes)
  expect(metadata(page).get('og:title')).toBe('Large report')
  expect(page).toContain('BOUNDARY-TAIL</body></html>')
  expect(full.headers.get('content-length')).toBe(String(bytes.byteLength))

  const head = await send(url, { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(head.headers.get('etag')).toBe(etag)
  expect(head.headers.get('content-length')).toBe(String(bytes.byteLength))
  expect((await head.arrayBuffer()).byteLength).toBe(0)

  const boundaryIndex = page.indexOf('BOUNDARY-TAIL')
  expect(boundaryIndex).toBeGreaterThan(0)
  const boundary = new TextEncoder().encode(page.slice(0, boundaryIndex)).byteLength
  expect(boundary).toBeGreaterThan(65536)
  const start = boundary - 24
  const end = boundary + 12
  const partial = await send(url, { headers: { Range: `bytes=${start}-${end}`, 'If-Range': etag as string } })
  expect(partial.status).toBe(206)
  expect(partial.headers.get('etag')).toBe(etag)
  expect(partial.headers.get('content-range')).toBe(`bytes ${start}-${end}/${bytes.byteLength}`)
  expect(partial.headers.get('content-length')).toBe(String(end - start + 1))
  expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.slice(start, end + 1))

  const scanner = await send(url, { headers: { Range: 'bytes=0-65535', 'User-Agent': twitter } })
  expect(scanner.status).toBe(206)
  expect(new Uint8Array(await scanner.arrayBuffer())).toEqual(bytes.slice(0, 65536))
  const suffix = await send(url, { headers: { Range: 'bytes=-10' } })
  expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(bytes.slice(-10))
  const pastEnd = await send(url, { headers: { Range: `bytes=${bytes.length}-` } })
  expect(pastEnd.status).toBe(416)
  expect(pastEnd.headers.get('content-range')).toBe(`bytes */${bytes.length}`)

  const stale = await send(url, { headers: { Range: 'bytes=0-19', 'If-Range': '"outdated"' } })
  expect(stale.status).toBe(200)
  expect(new Uint8Array(await stale.arrayBuffer())).toEqual(bytes)
})

it('follows short redirects to private cards and isolates independently revocable share images', async () => {
  const { send, call, owner } = await fixture()
  await call('publish', {
    slug: 'report',
    mode: 'replace',
    files: [
      { path: 'index.html', content: html },
      { path: 'og.png', content: png, encoding: 'base64' },
    ],
  })
  const privatePage = await signInToRead(owner, 'report')
  expect(privatePage.status).toBe(200)
  expect(privatePage.headers.get('etag')).toBeNull()
  expect(await privatePage.text()).toBe(html)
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
  expect(page.headers.get('etag')).toBeNull()
  const firstBody = await page.text()
  expect(firstBody).toContain('<body>Report body</body>')
  const firstBytes = new TextEncoder().encode(firstBody)
  const rangeEnd = firstBytes.length - 11
  const range = await send(target as string, { headers: { Range: `bytes=0-${rangeEnd}` } })
  expect(range.status).toBe(206)
  expect(range.headers.get('etag')).toBeNull()
  expect(range.headers.get('cache-control')).toContain('no-store')
  expect(range.headers.get('content-range')).toBe(`bytes 0-${rangeEnd}/${firstBytes.length}`)
  expect(range.headers.get('content-length')).toBe(String(rangeEnd + 1))
  const rangeBytes = new Uint8Array(await range.arrayBuffer())
  expect(rangeBytes).toEqual(firstBytes.slice(0, rangeEnd + 1))
  expect(metadata(new TextDecoder().decode(rangeBytes)).get('og:title')).toBe('Quarterly report')
  const firstTags = metadata(firstBody)
  const ordinaryPage = await send(target as string, { headers: { 'User-Agent': 'GenericLinkScanner/1.0' } })
  expect(ordinaryPage.headers.get('etag')).toBeNull()
  expect(await ordinaryPage.text()).toBe(firstBody)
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
  const revoked = await send(firstUrl, { headers: { 'User-Agent': 'GenericLinkScanner/1.0' } })
  expect(revoked.status).not.toBe(200)
  expect(await revoked.text()).not.toContain('Report body')
  const revokedShort = await send(`${short}/report`, { redirect: 'manual' })
  if (revokedShort.status === 302) {
    const revokedTarget = await send(revokedShort.headers.get('location') as string)
    expect(revokedTarget.status).not.toBe(200)
    expect(await revokedTarget.text()).not.toContain('Report body')
  } else {
    expect(revokedShort.status).not.toBe(200)
  }
  expect((await send(secondUrl)).status).toBe(200)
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
  const beforeResponse = await send(url, { headers: { 'User-Agent': twitter } })
  const beforeEtag = beforeResponse.headers.get('etag')
  expect(beforeEtag).toMatch(/^"[^"]+"$/)
  const beforeBody = await beforeResponse.text()
  expect(beforeBody).toContain('<body>Report body</body>')
  const before = metadata(beforeBody)
  expect(before.get('og:title')).toBe('Quarterly report')
  expect(before.get('twitter:card')).toBe('summary')
  expect(before.get('og:image')).toBeUndefined()
  expect(before.get('twitter:image')).toBeUndefined()
  await generate()
  const afterResponse = await send(url, { headers: { 'If-None-Match': beforeEtag as string } })
  expect(afterResponse.status).toBe(200)
  const afterEtag = afterResponse.headers.get('etag')
  expect(afterEtag).toMatch(/^"[^"]+"$/)
  expect(afterEtag).not.toBe(beforeEtag)
  const afterBody = await afterResponse.text()
  expect(afterBody).toContain('<body>Report body</body>')
  const after = metadata(afterBody)
  const staleRange = await send(url, { headers: { Range: 'bytes=0-19', 'If-Range': beforeEtag as string } })
  expect(staleRange.status).toBe(200)
  expect(await staleRange.text()).toBe(afterBody)
  expect((await send(url, { headers: { 'If-None-Match': afterEtag as string } })).status).toBe(304)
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
  expect(card).toContain('Body only')
  expect(await (await send(new URL('details.html', url), { headers })).text()).toBe(subpage)
})
