import { hexChecksum, putBlob } from './blobs'

async function pumpUpload(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  writer: WritableStreamDefaultWriter,
  size: number,
) {
  let remaining = size
  let tail: Uint8Array | undefined
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > remaining) {
        remaining = -1
        break
      }
      if (value.byteLength === 0) continue
      remaining -= value.byteLength
      // Do not let R2 see the complete body until EOF rules out any trailing bytes.
      if (remaining === 0) tail = value
      else await writer.write(value)
    }
    if (remaining !== 0) {
      await writer.abort().catch(() => {})
      return 400
    }
    if (tail) await writer.write(tail)
    await writer.close()
    return 204
  } catch (error) {
    await writer.abort(error).catch(() => {})
    return 503
  }
}

export async function storeUpload(
  bucket: R2Bucket,
  upload: { uploadId: string; sha256: string; size: number },
  body: ReadableStream<Uint8Array> | null,
) {
  const existing = await bucket.head(`blobs/${upload.sha256}`)
  const checksum = existing?.checksums.sha256
  const conflicting =
    existing && (!checksum || existing.size !== upload.size || hexChecksum(checksum) !== upload.sha256)
  // Verify possession even when the incumbent exists. Do not disclose a conflict before verification.
  const temporaryKey = existing ? `upload-verification/${upload.uploadId}` : null
  const fixed = body && new FixedLengthStream(upload.size)
  const reader = body?.getReader()
  const writer = fixed?.writable.getWriter()
  const piping = reader && writer ? pumpUpload(reader, writer, upload.size) : null
  try {
    let failure: unknown
    let put: R2Object | null = null
    try {
      const bytes = fixed?.readable ?? new Uint8Array()
      put = temporaryKey
        ? await bucket.put(temporaryKey, bytes, { sha256: upload.sha256 })
        : await putBlob(bucket, upload.sha256, bytes, upload.sha256)
    } catch (error) {
      failure = error
    }
    if (!put && reader && writer) await Promise.allSettled([reader.cancel(), writer.abort()])
    const status = (await piping) ?? 204
    if (failure) {
      if (status === 400) return 400
      return failure instanceof Error && /10037|bad.?digest|checksum/i.test(failure.message) ? 422 : 503
    }
    if (!put) return 409
    if (status !== 204) return status
    return put.size !== upload.size ? 400 : conflicting ? 409 : 204
  } finally {
    reader?.releaseLock()
    writer?.releaseLock()
    if (temporaryKey) await bucket.delete(temporaryKey)
  }
}
