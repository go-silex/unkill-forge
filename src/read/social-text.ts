import { Buffer, isUtf8 } from 'node:buffer'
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

// Only the in-memory HTML parser is optional. R2 reads and cover lookups must
// still propagate failures, and a failed parse must not expose partial metadata.
async function parseHtml(parser: HTMLRewriter, input: Response) {
  try {
    await parser.transform(input).body?.pipeTo(new WritableStream())
    return true
  } catch {
    return false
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
        // A quoted label is one value, even if it contains spaces or semicolons.
        const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^'";\s]+))/i.exec(content)
        label = match?.[1] ?? match?.[2] ?? match?.[3] ?? null
      }
      decoder = decoderFor(label)
      if (decoder?.encoding.startsWith('utf-16')) decoder = new TextDecoder()
      if (decoder?.encoding === 'x-user-defined') decoder = new TextDecoder('windows-1252')
    },
  })
  return (await parseHtml(scan, new Response(bytes.subarray(0, 1024)))) ? decoder : null
}

async function htmlDecoder(bytes: Uint8Array<ArrayBuffer>, type: string) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return { decoder: null, bom: 3, declared: false }
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return { decoder: new TextDecoder('utf-16le'), bom: 2, declared: false }
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return { decoder: new TextDecoder('utf-16be'), bom: 2, declared: false }
  const transport = decoderFor(new MIMEType(type).params.get('charset'))
  if (transport) return { decoder: transport, bom: 0, declared: false }
  const decoder = await declaredDecoder(bytes)
  return { decoder, bom: 0, declared: decoder !== null }
}

// Only for a malformed UTF-8 prefix. Latin-1 maps each byte to a distinct code
// point without changing HTML delimiters. Recover the exact bytes per field so
// a bad byte in the body cannot invalidate a title or a literal U+FFFD.
function decodeField(value: string, truncated = false) {
  const bytes = Buffer.from(value, 'latin1')
  try {
    // At the read boundary, leave an incomplete final character unconsumed.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: truncated })
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

export type HtmlPrefix = {
  bytes: Uint8Array<ArrayBuffer>
  bom: number
  encoding: string
  declared: boolean
}

export async function readSocialHead(bucket: R2Bucket, file: { sha256: string; size: number; type: string }) {
  const blob = await openBlob(
    bucket,
    file.sha256,
    file.size > 0 ? { offset: 0, length: Math.min(file.size, MAX_HTML_BYTES) } : undefined,
  )
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const { decoder, bom, declared } = await htmlDecoder(bytes, file.type)
  const encoding = decoder?.encoding ?? 'utf-8'
  const byteFields = encoding === 'utf-8' && !isUtf8(bytes)
  const text = await fields(bytes, decoder, byteFields, file.size > bytes.length)
  return { bytes, encoding, bom, declared, text }
}

async function fields(
  bytes: Uint8Array<ArrayBuffer>,
  decoder: TextDecoder | null,
  byteFields: boolean,
  truncated: boolean,
): Promise<{ title?: string; description?: string; twitterTitle?: string; twitterDescription?: string }> {
  const source = new Response(
    decoder && decoder.encoding !== 'utf-8'
      ? decoder.decode(bytes, { stream: truncated })
      : byteFields
        ? Buffer.from(bytes.buffer).toString('latin1')
        : bytes,
  )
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
        if (value === null || metadata.has(key)) return
        const field = byteFields ? decodeField(value) : value
        if (field !== undefined) metadata.set(key, field)
      },
    })
    .on('title', {
      element(element) {
        collectingTitle = !inBody && !titleSeen && element.namespaceURI === 'http://www.w3.org/1999/xhtml'
        if (collectingTitle) {
          titleSeen = true
          element.onEndTag(() => {
            collectingTitle = false
          })
        }
      },
      text(chunk) {
        if (collectingTitle) pageTitle += chunk.text
      },
    })
  if (!(await parseHtml(rewriter, source))) return {}
  const heading = byteFields ? decodeField(pageTitle, collectingTitle && truncated) : pageTitle
  const twitterTitle = clean(metadata.get('twitter:title'), MAX_TITLE)
  const twitterDescription = clean(metadata.get('twitter:description'), MAX_DESCRIPTION)
  const title = clean(metadata.get('og:title'), MAX_TITLE) ?? twitterTitle ?? clean(heading, MAX_TITLE)
  const description =
    clean(metadata.get('og:description'), MAX_DESCRIPTION) ??
    twitterDescription ??
    clean(metadata.get('description'), MAX_DESCRIPTION)
  return { title, description, twitterTitle, twitterDescription }
}
