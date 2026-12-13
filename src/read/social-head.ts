import { Buffer } from 'node:buffer'
import { headElements, metaKey } from './head-elements'
import type { HtmlPrefix } from './social-text'

const managed =
  /^(?:og:(?:type|site_name|title|description|url|image(?::.*)?)|twitter:(?:card|title|description|image(?::.*)?))$/i

// Mark byte spans on a structural copy. HTMLRewriter knows about quoted attributes,
// comments and raw-text elements, but does not expose source offsets. Each character
// here represents one original byte (or one UTF-16 code unit); the marker cannot occur
// in the copy. Never serialize the artefact through the parser or flush a split character.
const mark = '\ue000'
async function locate(source: string) {
  let inserted = false
  let body = false
  let precedingText = 0
  const options = { html: true }
  const parser = headElements(
    (tag, inHead) => {
      body = !inHead
      if (!inserted) {
        if (tag.tagName === 'head') tag.prepend(mark, options)
        else tag.before(mark, options) // omitted head start tag
        inserted = true
      }
      if (inHead && tag.tagName === 'meta' && managed.test(metaKey(tag))) {
        tag.before(mark, options)
        tag.after(mark, options)
      }
    },
    (chunk, precedingLength) => {
      body = true
      if (inserted) return
      chunk.before(mark, options)
      precedingText = precedingLength
    },
  )
  let html: string
  try {
    html = await parser.transform(new Response(source)).text()
  } catch {
    return null
  }
  const offsets: number[] = []
  for (let i = html.indexOf(mark); i >= 0; i = html.indexOf(mark, i + 1)) offsets.push(i - offsets.length)
  // In a text-only fragment the marker is on the last chunk of the first
  // body node. Insert before the whole node, not in the middle of its bytes.
  if (precedingText) offsets[0] -= precedingText
  return { offsets, body }
}

async function boundaries(source: string) {
  const full = await locate(source)
  if (full?.offsets.length) return full.offsets

  // Strict parsing can reject an ambiguous body *after* a valid head. Recover
  // the head spans from a parseable prefix, never from a regex over arbitrary HTML.
  // Stop at the first successful probe reaching the body (at most 16 probes).
  if (!full) {
    let low = 0
    let high = source.length
    let last: number[] = []
    while (high - low > 1) {
      const mid = (low + high) >>> 1
      const result = await locate(source.slice(0, mid))
      if (result) {
        if (result.body) return result.offsets
        last = result.offsets
        low = mid
      } else high = mid
    }
    if (last.length) return last
  }
  return [/^(?:\s|<!--[\s\S]*?-->|<!doctype\b[^>]*>)*/i.exec(source)?.[0].length ?? 0]
}

export async function embedCard({ bytes, encoding, bom, declared }: HtmlPrefix, markup: string) {
  const wide = encoding.startsWith('utf-16')
  const be = encoding === 'utf-16be'
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  const data = raw.subarray(bom)
  const units = be ? Buffer.from(data.subarray(0, data.length & ~1)).swap16() : data
  const source = wide ? units.toString('utf16le').replace(/[\u0080-\uffff]/g, '?') : data.toString('latin1')
  const positions = (await boundaries(source)).map((offset) => bom + offset * (wide ? 2 : 1))
  // Keep the sniffed encoding in the first 1,024 bytes even for large cards.
  if (declared) markup = `<meta charset="${encoding}">${markup}`
  if (!wide && encoding !== 'utf-8') markup = markup.replace(/\P{ASCII}/gu, (c) => `&#${c.codePointAt(0)};`)
  const tags = Buffer.from(markup, wide ? 'utf16le' : 'utf8')
  const parts = [raw.subarray(0, positions[0]), be ? tags.swap16() : tags]
  for (let i = 0; i < positions.length; i += 2) parts.push(raw.subarray(positions[i], positions[i + 1]))
  return { bytes: Buffer.concat(parts), consumed: bytes.length }
}
