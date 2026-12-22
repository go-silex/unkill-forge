import { ArtefactError } from './artefact-error'
import { type ArtefactFile, checkPath, tooLarge } from './artefact-head'
import { contentType, storeBlobs } from './blobs'

type InlineFile = { path: string; content: string; encoding?: 'utf8' | 'base64'; type?: string }
export type PublicationFile = InlineFile | { path: string; uploadId: string }
type PendingFile = { path: string; type: string; bytes: Uint8Array }

function inlineBytes(file: InlineFile, remaining: number, limit: number): Uint8Array {
  if (file.encoding !== 'base64') {
    if (!file.content.isWellFormed())
      throw new ArtefactError('invalid_input', 'UTF-8 content contains a lone surrogate')
    if (file.content.length > remaining) throw tooLarge('Decoded inline bytes', limit)
    const bytes = new TextEncoder().encode(file.content)
    if (bytes.length > remaining) throw tooLarge('Decoded inline bytes', limit)
    return bytes
  }
  const content = file.content
  const padding = content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0
  if (Math.floor(((content.length - padding) * 3) / 4) > remaining)
    throw tooLarge('Decoded inline bytes', limit)
  let decoded: string
  try {
    if (/[^A-Za-z0-9+/=]/.test(content)) throw new Error('Invalid base64 alphabet')
    decoded = atob(content)
  } catch {
    throw new ArtefactError('invalid_input', 'Invalid base64 file content')
  }
  if (decoded.length > remaining) throw tooLarge('Decoded inline bytes', limit)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return bytes
}

// The files a publication names, checked and decoded; nothing is read or stored.
export function readFiles(files: PublicationFile[], removed: string[] | undefined, maxBytes: number) {
  const deletes = new Set(removed)
  for (const path of deletes) checkPath(path)
  const changedPaths = new Set<string>()
  const pending: PendingFile[] = []
  const uploaded: { path: string; uploadId: string }[] = []
  let remaining = maxBytes
  for (const file of files) {
    checkPath(file.path)
    if (changedPaths.has(file.path) || deletes.has(file.path)) {
      throw new ArtefactError(
        'invalid_input',
        'A path cannot be published twice or published and deleted together',
      )
    }
    changedPaths.add(file.path)
    if ('uploadId' in file) {
      uploaded.push(file)
      continue
    }
    const bytes = inlineBytes(file, remaining, maxBytes)
    remaining -= bytes.length
    pending.push({ path: file.path, type: file.type ?? contentType(file.path), bytes })
  }
  return { deletes, changedPaths, pending, uploaded }
}

// Stores the inline files ahead of the publication's batch, which rechecks `epoch`. `limit` bounds the new
// blobs, or every distinct one when the author must not learn what Forge already holds.
export async function stageFiles(
  db: D1Database,
  blobs: R2Bucket,
  pending: PendingFile[],
  limit: number,
  counted: 'new' | 'every' = 'new',
) {
  // Snapshot before storage: a claim that came and went since dedup still invalidates this write.
  const epoch = await db
    .prepare('SELECT epoch FROM blob_purge_epoch WHERE singleton = 1')
    .first<number>('epoch')
  if (epoch === null) throw new Error('Missing blob purge epoch')
  const hashes = await storeBlobs(db, blobs, pending, limit, counted)
  if (!hashes) {
    throw new ArtefactError(
      'too_large',
      counted === 'every'
        ? `More than ${limit} distinct inline files; send the others as uploads`
        : `More than ${limit} new blobs would be written; split into several merge publishes`,
    )
  }
  const newFiles = pending.map(
    ({ path, type, bytes }, index): ArtefactFile => ({
      path,
      type,
      size: bytes.length,
      sha256: hashes[index],
    }),
  )
  return { epoch, newFiles }
}
