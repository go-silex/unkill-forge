import { hexChecksum, openBlob } from '../core/blobs'
import { readHeaders } from './headers'

const encoder = new TextEncoder()

type Prefix = { bytes: Uint8Array<ArrayBuffer>; consumed: number }

async function representationTag(sha256: string, type: string, prefix?: Prefix) {
  if (prefix) {
    const hash = hexChecksum(await crypto.subtle.digest('SHA-256', prefix.bytes))
    sha256 = `${sha256}.${prefix.consumed}.${hash}`
  }
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(type))
  return `"${sha256}.${new DataView(digest).getUint32(0).toString(16).padStart(8, '0')}"`
}

function matchesETag(value: string | null, tag: string): boolean {
  if (!value) return false
  if (value.trim() === '*') return true
  for (const [candidate] of value.matchAll(/(?:W\/)?"[^"]*"/g)) {
    if (candidate === tag || (candidate.startsWith('W/') && candidate.slice(2) === tag)) return true
  }
  return false
}

function singleRange(value: string | null, size: number) {
  // Unknown units, malformed ranges and multipart ranges fall back to the whole file.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value?.trim() ?? '')
  if (!match || (!match[1] && !match[2])) return undefined
  if (!match[1]) {
    const length = Math.min(Number(match[2]), size)
    return length > 0 ? { offset: size - length, length } : null
  }
  const offset = Number(match[1])
  if (match[2]) {
    // Compare decimal strings so reversed ranges remain invalid even beyond Number precision.
    const first = match[1].replace(/^0+/, '')
    const last = match[2].replace(/^0+/, '')
    if (first.length > last.length || (first.length === last.length && first > last)) return undefined
  }
  if (offset >= size) return null
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return { offset, length: end - offset + 1 }
}

// Offsets on the wire refer to the rewritten prefix followed by the untouched blob tail.
async function fileBody(
  bucket: R2Bucket,
  sha256: string,
  length: number,
  range?: { offset: number; length: number },
  prefix?: Prefix,
) {
  if (!prefix) return (await openBlob(bucket, sha256, range)).body
  const offset = range?.offset ?? 0
  const first = prefix.bytes.subarray(offset, offset + length)
  if (first.length === length) return first
  const tail = await openBlob(bucket, sha256, {
    offset: prefix.consumed + Math.max(0, offset - prefix.bytes.length),
    length: length - first.length,
  })
  if (!first.length) return tail.body

  const { readable, writable } = new FixedLengthStream(length)
  const writer = writable.getWriter()
  const lead = writer.write(first)
  writer.releaseLock()
  // The response must begin draining before the write can finish. pipeTo propagates
  // a failed tail to the response and cancels the R2 stream on client disconnect.
  void lead
    .then(
      () => tail.body.pipeTo(writable),
      (error) => tail.body.cancel(error),
    )
    .catch(() => {})
  return readable
}

export async function serveFile(
  request: Request,
  bucket: R2Bucket,
  file: { sha256: string; size: number; type: string },
  isPublic: boolean,
  allowIndexing: boolean,
  prefix?: Prefix,
): Promise<Response> {
  const size = file.size + (prefix ? prefix.bytes.length - prefix.consumed : 0)
  const headers = readHeaders(isPublic, isPublic && allowIndexing)
  headers.set('Accept-Ranges', 'bytes')
  const tag = isPublic ? await representationTag(file.sha256, file.type, prefix) : null
  if (tag) headers.set('ETag', tag)
  if (tag && matchesETag(request.headers.get('If-None-Match'), tag)) {
    headers.set('Content-Type', file.type)
    return new Response(null, { status: 304, headers })
  }
  const ifRange = request.headers.get('If-Range')
  const range =
    request.method === 'GET' && (!ifRange || ifRange === tag)
      ? singleRange(request.headers.get('Range'), size)
      : undefined
  if (range === null) {
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  headers.set('Content-Type', file.type)
  const length = range?.length ?? size
  headers.set('Content-Length', String(length))
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + length - 1}/${size}`)
  }
  const body = request.method === 'HEAD' ? null : await fileBody(bucket, file.sha256, length, range, prefix)
  return new Response(body, { status: range ? 206 : 200, headers })
}
