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

export async function socialText(
  bucket: R2Bucket,
  file: { sha256: string; size: number; type: string },
): Promise<{ title?: string; description?: string; twitterTitle?: string; twitterDescription?: string }> {
  const blob = await openBlob(
    bucket,
    file.sha256,
    file.size > 0 ? { offset: 0, length: Math.min(file.size, MAX_HTML_BYTES) } : undefined,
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
  const source = new Response(blob.body, { headers: { 'Content-Type': file.type } })
  let output: Response
  try {
    output = rewriter.transform(source)
  } catch (error) {
    // Unsupported character sets fail synchronously, before the parser reads the stream.
    if (!(error instanceof Error && /encoding|charset/i.test(error.message))) throw error
    await blob.body.cancel()
    return {}
  }
  // Drive the handlers without buffering a second copy of the input.
  await output.body?.pipeTo(new WritableStream())
  const twitterTitle = clean(metadata.get('twitter:title'), MAX_TITLE)
  const twitterDescription = clean(metadata.get('twitter:description'), MAX_DESCRIPTION)
  const title = clean(metadata.get('og:title'), MAX_TITLE) ?? twitterTitle ?? clean(pageTitle, MAX_TITLE)
  const description =
    clean(metadata.get('og:description'), MAX_DESCRIPTION) ??
    twitterDescription ??
    clean(metadata.get('description'), MAX_DESCRIPTION)
  return { title, description, twitterTitle, twitterDescription }
}
