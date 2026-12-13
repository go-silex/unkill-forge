import { MIMEType } from 'node:util'
import { openBlob, textSlice } from '../core/blobs'

const MAX_HTML_BYTES = 64 * 1024
const MAX_TITLE = 200
const MAX_DESCRIPTION = 500

// HTMLRewriter exposes source text and attributes without decoding character references.
const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function clean(value: string | undefined, limit: number): string | undefined {
  if (!value) return undefined
  const decoded = value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][\da-z]+);/gi, (original, entity: string) => {
    if (entity[0] !== '#') return Object.hasOwn(entities, entity) ? entities[entity] : original
    const hex = entity[1]?.toLowerCase() === 'x'
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
      ? '\ufffd'
      : String.fromCodePoint(code)
  })
  const normalized = decoded.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  return textSlice(normalized, 0, limit).text.trimEnd() || undefined
}

function decoderFor(label: string | null) {
  if (!label) return null
  try {
    return new TextDecoder(label)
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

// Only inspect declarations if the transport provided no usable charset. Parse tags
// rather than searching raw text: comments and script strings can contain sample markup.
async function declaredDecoder(bytes: Uint8Array<ArrayBuffer>): Promise<TextDecoder | null> {
  let decoder: TextDecoder | null = null
  const scan = new HTMLRewriter().on('meta', {
    element(tag) {
      if (decoder) return
      let label = tag.getAttribute('charset')
      if (!label && tag.getAttribute('http-equiv')?.trim().toLowerCase() === 'content-type') {
        const content = tag.getAttribute('content') ?? ''
        label = /(?:^|;)\s*charset\s*=\s*['"]?([^;'"\s]+)/i.exec(content)?.[1] ?? null
      }
      decoder = decoderFor(label)
      if (decoder?.encoding.startsWith('utf-16')) decoder = new TextDecoder()
      if (decoder?.encoding === 'x-user-defined') decoder = new TextDecoder('windows-1252')
    },
  })
  await scan.transform(new Response(bytes.subarray(0, 1024))).body?.pipeTo(new WritableStream())
  return decoder
}

// A BOM takes precedence over the stored Content-Type. Keep the common UTF-8 path
// in bytes; transcode only when the page actually uses another encoding.
async function htmlSource(bytes: Uint8Array<ArrayBuffer>, type: string) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new Response(bytes.subarray(3))
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new Response(new TextDecoder('utf-16le').decode(bytes))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new Response(new TextDecoder('utf-16be').decode(bytes))

  const charset = new MIMEType(type).params.get('charset')
  const decoder = decoderFor(charset) ?? (await declaredDecoder(bytes))
  if (decoder) return new Response(decoder.encoding === 'utf-8' ? bytes : decoder.decode(bytes))

  // Do not turn malformed, unlabeled text into a title full of replacement characters.
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
    return new Response(utf8.decode(bytes, { stream: bytes.length === MAX_HTML_BYTES }))
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
}

export async function socialText(
  bucket: R2Bucket,
  file: { sha256: string; size: number; type: string },
): Promise<{ title?: string; description?: string; twitterTitle?: string; twitterDescription?: string }> {
  const blob = await openBlob(
    bucket,
    file.sha256,
    file.size > 0 ? { offset: 0, length: Math.min(file.size, MAX_HTML_BYTES) } : undefined,
  )
  const source = await htmlSource(new Uint8Array(await blob.arrayBuffer()), file.type)
  if (!source) return {}
  const metadata = new Map<string, string>()
  let pageTitle = ''
  let titleSeen = false
  let collectingTitle = false
  let inBody = false
  const rewriter = new HTMLRewriter()
    .on('body', {
      element() {
        inBody = true
      },
    })
    .on('meta', {
      element(element) {
        if (inBody) return
        const key = (element.getAttribute('property') ?? element.getAttribute('name'))?.trim().toLowerCase()
        if (
          !key ||
          !['og:title', 'twitter:title', 'og:description', 'twitter:description', 'description'].includes(key)
        )
          return
        const value = element.getAttribute('content')
        if (value !== null && !metadata.has(key)) metadata.set(key, value)
      },
    })
    .on('title', {
      element(element) {
        collectingTitle = !inBody && !titleSeen && element.namespaceURI === 'http://www.w3.org/1999/xhtml'
        if (collectingTitle) titleSeen = true
      },
      text(chunk) {
        if (collectingTitle) pageTitle += chunk.text
      },
    })
  await rewriter.transform(source).body?.pipeTo(new WritableStream())
  const twitterTitle = clean(metadata.get('twitter:title'), MAX_TITLE)
  const twitterDescription = clean(metadata.get('twitter:description'), MAX_DESCRIPTION)
  const title = clean(metadata.get('og:title'), MAX_TITLE) ?? twitterTitle ?? clean(pageTitle, MAX_TITLE)
  const description =
    clean(metadata.get('og:description'), MAX_DESCRIPTION) ??
    twitterDescription ??
    clean(metadata.get('description'), MAX_DESCRIPTION)
  return { title, description, twitterTitle, twitterDescription }
}
