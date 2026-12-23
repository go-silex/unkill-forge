import { env } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { headElements } from '../src/read/head-elements'
import { embedCard } from '../src/read/social-head'
import { readSocialHead } from '../src/read/social-text'
import { reset } from './storage'

const bucket = (env as typeof env & { BLOBS: R2Bucket }).BLOBS

beforeEach(reset)

async function fields(...args: Parameters<typeof readSocialHead>) {
  return (await readSocialHead(...args)).text
}

async function document(content: string) {
  const sha256 = crypto.randomUUID()
  await bucket.put(`blobs/${sha256}`, content)
  return { sha256, size: new TextEncoder().encode(content).byteLength, type: 'text/html; charset=utf-8' }
}

it('classifies complete text nodes when the input stream splits a character reference', async () => {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of ['<head>&#', 'x2', '0;&New', 'Line;<meta name="kept">&#', '65;<meta name="body">'])
        controller.enqueue(new TextEncoder().encode(piece))
      controller.close()
    },
  })
  const names: string[] = []
  const parser = headElements((tag, inHead) => {
    if (inHead && tag.tagName === 'meta') names.push(tag.getAttribute('name') ?? '')
  })
  await parser.transform(new Response(source)).text()
  expect(names).toEqual(['kept'])
})

it('inserts before the first full text node without consuming the prologue or encoded text', async () => {
  const prologue = '<!doctype html><html lang="fr">'
  const text = 'Café &#32; menu'
  const head = await readSocialHead(bucket, await document(prologue + text))
  const tags = '<meta property="og:title" content="Menu">'
  expect(new TextDecoder().decode((await embedCard(head, tags)).bytes)).toBe(prologue + tags + text)
})

it('preserves independent social text and decodes entities once', async () => {
  const file = await document(`<!doctype html><html><head>
    <title>Page title</title><meta name="description" content="Standard">
    <meta name="twitter:title" content="Twitter"><meta name="twitter:description" content="Twitter description">
    <meta property="og:title" content="  Bread &amp; butter &#x1D7D9;  ">
    <meta property="og:description" content="A &quot;quote&quot; &amp;amp; more">
    </head><body>Body must not be used</body></html>`)
  expect(await fields(bucket, file)).toEqual({
    title: 'Bread & butter 𝟙',
    description: 'A "quote" &amp; more',
    twitterTitle: 'Twitter',
    twitterDescription: 'Twitter description',
  })
})

it('falls back to twitter and title without using body or scripts', async () => {
  const file = await document(`<head><title> Page\n title &amp; more </title>
    <meta property="og:title" content="  "><meta name="twitter:description" content=" Summary ">
    </head><body><script>"<meta property='og:title' content='secret'>"</script>Private body</body>`)
  expect(await fields(bucket, file)).toEqual({
    title: 'Page title & more',
    description: 'Summary',
    twitterDescription: 'Summary',
  })
  expect(
    await fields(
      bucket,
      await document(
        '<body>Only body<svg><title>Body title</title></svg><meta name="description" content="Body"></body>',
      ),
    ),
  ).toEqual({})
  expect(await fields(bucket, await document(''))).toEqual({})
})

it('bounds R2 reads and output, without hiding missing blobs', async () => {
  const file = await document(
    `<title>${'a'.repeat(1000)}</title>${' '.repeat(70 * 1024)}<meta property="og:title" content="too late">`,
  )
  expect(await fields(bucket, file)).toEqual({ title: 'a'.repeat(200) })
  await expect(fields(bucket, { ...file, sha256: crypto.randomUUID() })).rejects.toThrow(
    'Missing artefact blob',
  )
})

it('reads the declared upload charset and omits text for an unsupported charset', async () => {
  const sha256 = crypto.randomUUID()
  const ascii = new TextEncoder()
  const bytes = new Uint8Array([
    ...ascii.encode('<title>Caf'),
    0xe9,
    ...ascii.encode('</title><meta name="description" content="5 '),
    0x80,
    ...ascii.encode('">'),
  ])
  await bucket.put(`blobs/${sha256}`, bytes)
  const file = { sha256, size: bytes.length, type: 'text/html; charset=windows-1252' }
  expect(await fields(bucket, file)).toEqual({ title: 'Café', description: '5 €' })
  expect(await fields(bucket, { ...file, type: 'text/html; charset=unknown' })).toEqual({})
})

it('prefers a byte order mark over the transport, and the transport over conflicting meta', async () => {
  const title = '<title>Café</title>'
  const marked = await document(String.fromCharCode(0xfeff) + title)
  expect(await fields(bucket, { ...marked, type: 'text/html; charset=windows-1252' })).toEqual({
    title: 'Café',
  })
  const unmarked = await document(`<meta charset=windows-1252>${title}`)
  const type = 'text/html; note="test; charset=windows-1252"; charset="UTF-8"'
  expect(await fields(bucket, { ...unmarked, type })).toEqual({ title: 'Café' })
  for (const littleEndian of [true, false]) {
    const bytes = new Uint8Array((title.length + 1) * 2)
    const view = new DataView(bytes.buffer)
    view.setUint16(0, 0xfeff, littleEndian)
    for (let i = 0; i < title.length; i++) view.setUint16(2 * (i + 1), title.charCodeAt(i), littleEndian)
    const sha256 = crypto.randomUUID()
    await bucket.put(`blobs/${sha256}`, bytes)
    expect(await fields(bucket, { sha256, type, size: bytes.length })).toEqual({ title: 'Café' })
    const head = await readSocialHead(bucket, { sha256, type, size: bytes.length })
    const tags = '<meta property="og:title" content="Café">'
    const served = await embedCard(head, tags)
    expect(served.bytes.subarray(0, 2).equals(bytes.subarray(0, 2))).toBe(true)
    expect(new TextDecoder(head.encoding).decode(served.bytes)).toBe(tags + title)
  }
})

it.each([
  ['text/html', '<meta charset="windows-1252">'],
  ['text/html; charset=unknown', '<META content="text/html; charset=iso-8859-1" http-equiv=Content-Type>'],
])('resolves early HTML declarations when %s has no usable charset', async (type, declaration) => {
  const prefix = `<!-- <meta charset=utf-8> --><script>"<meta charset=utf-8>"</script>${declaration}`
  const bytes = Uint8Array.from(`${prefix}<title>Café</title>`, (c) => c.charCodeAt(0))
  const sha256 = crypto.randomUUID()
  await bucket.put(`blobs/${sha256}`, bytes)
  const head = await readSocialHead(bucket, { sha256, type, size: bytes.length })
  expect(head.text).toEqual({ title: 'Café' })
  const served = await embedCard(head, '<meta property="og:title" content="Café">')
  const decoded = new TextDecoder('windows-1252').decode(served.bytes)
  const inserted = '<meta charset="windows-1252"><meta property="og:title" content="Caf&#233;">'
  expect(decoded).toContain(inserted)
  expect(decoded.replace(inserted, '')).toBe(`${prefix}<title>Café</title>`)
})

it.each([
  `"text/html; charset='windows-1252 typo'"`,
  `'text/html; charset="windows-1252;typo"'`,
  `"text/html; charset='windows-1252"`,
])('skips the whole invalid pragma %s and accepts the next declaration', async (content) => {
  const file = await document(`<meta http-equiv="content-type" content=${content}>
    <meta charset="utf-8"><title>Café</title>`)
  expect(await fields(bucket, { ...file, type: 'text/html' })).toEqual({ title: 'Café' })
})

it('preserves both titles when the body has an invalid byte, and falls back only for a damaged field', async () => {
  const sha256 = crypto.randomUUID()
  const source = `<head><meta property="og:title" content="Report">
    <meta name="twitter:title" content="Short report">
    <meta property="og:description" content="Café">
    <meta name="description" content="Intact description"></head><body>Café</body>`
  const bytes = Uint8Array.from(source, (c) => c.charCodeAt(0))
  await bucket.put(`blobs/${sha256}`, bytes)
  expect(await fields(bucket, { sha256, type: 'text/html', size: bytes.length })).toEqual({
    title: 'Report',
    twitterTitle: 'Short report',
    description: 'Intact description',
  })
})

it('keeps readable metadata when only the body is malformed', async () => {
  const sha256 = crypto.randomUUID()
  const source = `<meta property="og:title" content="Report"><meta name="twitter:title" content="News"><body>Café`
  const bytes = Uint8Array.from(source, (c) => c.charCodeAt(0))
  await bucket.put(`blobs/${sha256}`, bytes)
  expect(await fields(bucket, { sha256, type: 'text/html', size: bytes.length })).toEqual({
    title: 'Report',
    twitterTitle: 'News',
  })
})

it('preserves an intentional replacement character even with malformed bytes elsewhere', async () => {
  const content = '<title>Café �</title><meta name="description" content="The � character"><body>'
  const file = await document(content)
  const expected = { title: 'Café �', description: 'The � character' }
  expect(await fields(bucket, file)).toEqual(expected)
  const bytes = new Uint8Array([...new TextEncoder().encode(content), 0xe9])
  const sha256 = crypto.randomUUID()
  await bucket.put(`blobs/${sha256}`, bytes)
  expect(await fields(bucket, { ...file, sha256, size: bytes.length })).toEqual(expected)
})

it.each(['LE', 'BE'])('does not flush a split UTF-16%s surrogate pair into the card title', async (order) => {
  for (const prefix of ['', 'Café']) {
    const start = `<title>${prefix}`
    const padding = ' '.repeat(32 * 1024 - 2 - start.length)
    const page = `${padding}${start}${String.fromCodePoint(0x1d7d9)} continued</title>`
    const bytes = new Uint8Array((page.length + 1) * 2)
    const view = new DataView(bytes.buffer)
    view.setUint16(0, 0xfeff, order === 'LE')
    for (let i = 0; i < page.length; i++) view.setUint16(2 * (i + 1), page.charCodeAt(i), order === 'LE')
    const sha256 = crypto.randomUUID()
    await bucket.put(`blobs/${sha256}`, bytes)
    const text = await fields(bucket, { sha256, type: 'text/html', size: bytes.length })
    expect(text.title).toBe(prefix || undefined)
  }
})

it('inserts inside a real head and preserves the BOM, scripts, body, and partial UTF-8 bytes', async () => {
  const opening = '\ufeff<!doctype html><!-- <head> --><html lang="fr"><head data-x=">">'
  const original = `<title>Café</title><script>const text = '<meta property="og:image">'</script></head><body>Café \ue000`
  const stale = '<meta property="og:image" content="old"><meta name="twitter:image" content="old">'
  const start = opening + stale + original
  const content = `${start}${'x'.repeat(65535 - new TextEncoder().encode(start).length)}é end`
  const head = await readSocialHead(bucket, await document(content))
  expect(head.text.title).toBe('Café')
  const tags = '<meta property="og:title" content="Café">'
  const served = await embedCard(head, tags)
  const expected = new TextEncoder().encode(content.replace(stale, tags))
  expect(served.consumed).toBe(65536)
  expect(served.bytes.at(-1)).toBe(0xc3)
  expect(served.bytes.equals(expected.subarray(0, expected.length - 5))).toBe(true)
})

it('keeps the complete title characters before the 64 KiB boundary', async () => {
  const prefix = '<title>First part'
  const content = `${' '.repeat(64 * 1024 - prefix.length - 1)}${prefix}é continued</title>`
  expect(await fields(bucket, await document(content))).toEqual({ title: 'First part' })
})

it.each([
  ['<option>Option</option>', { title: 'Report' }],
  ['<textarea>Ambiguous</textarea>', {}],
])('keeps metadata only after a successful parse of unlabeled HTML with %s', async (markup, expected) => {
  const sha256 = crypto.randomUUID()
  const html = `<title>Report</title><body>Café<select><template>${markup}</template></select>`
  const bytes = Uint8Array.from(html, (c) => c.charCodeAt(0))
  await bucket.put(`blobs/${sha256}`, bytes)
  expect(await fields(bucket, { sha256, type: 'text/html', size: bytes.length })).toEqual(expected)
})

it('uses UTF-8 when both charset labels are unknown and ignores late declarations', async () => {
  const file = await document(
    `<meta charset=unknown>${' '.repeat(1024)}<meta charset=windows-1252><title>Café</title>`,
  )
  expect(await fields(bucket, { ...file, type: 'text/html; charset=unknown' })).toEqual({ title: 'Café' })
})
