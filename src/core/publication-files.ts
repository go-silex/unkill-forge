import { type Actor, isContextual, isDelegated } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { type ArtefactFile, checkPath, tooLarge } from './artefact-head'
import { contentType, storeBlobs } from './blobs'

type InlineFile = { path: string; content: string; encoding?: 'utf8' | 'base64'; type?: string }
export type PublicationFile = InlineFile | { path: string; uploadId: string }
export type Receipt = { path: string; uploadId: string }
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
  const uploaded: Receipt[] = []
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

// Bound JSON stays small however many receipts a publication names.
export function receiptChunks(uploaded: Receipt[]): string[] {
  const chunks: string[] = []
  for (let start = 0; start < uploaded.length; start += 256)
    chunks.push(JSON.stringify(uploaded.slice(start, start + 256)))
  return chunks
}

// The upload `u` named by an entry of ?1, sent for slug ?2 by ?3.
export const receiptSql = `u.upload_id = json_extract(entry.value, '$.uploadId')
  AND u.path = json_extract(entry.value, '$.path') AND u.slug = ?2 AND u.member_id = ?3`
// Whether the chosen document takes uploads prepared in `context`, under contract version 2: it still
// exists at that slug, belongs to this instance or to none, and has that same context or, like them, none.
// The issue, the admission and the commit each ask it in the statement that decides, so a document renamed
// or purged since it was chosen takes nothing, whatever holds the slug now.
export const takesUploadsSql = (d: { id: string; slug: string; instance: string; context: string }) =>
  `EXISTS (SELECT 1 FROM artefacts d WHERE d.id = ${d.id} AND d.slug = ${d.slug} AND d.deleted_at IS NULL
    AND (d.context_instance IS NULL OR d.context_instance = ${d.instance}) AND d.context_ref IS ${d.context})`
// Where uploads may be published: a settled context (version 1 has none), or that of an existing document.
export type UploadTarget = { context: string | null } | { document: string; instance: string }
// The target of a revision of the document `id`.
export const uploadTarget = (actor: Actor, id: string): UploadTarget =>
  isDelegated(actor) && isContextual(actor)
    ? { document: id, instance: actor.delegated.instance }
    : { context: null }
const chosen = { id: '?6', slug: '?2', instance: '?4', context: 'u.context_ref' }
// Whether it can be published: ?4 is the settled context, or the instance of the document ?6. The one hour
// to publish it is judged now, or at ?5, when `stageFiles` admitted this attempt.
export const usableUploadSql = (target: UploadTarget) => `${receiptSql}
  AND ${'document' in target ? takesUploadsSql(chosen) : 'u.context_ref IS ?4'} AND u.state = 'stored'
  AND u.member_generation = (SELECT generation FROM members WHERE id = u.member_id)
  AND u.expires_at > COALESCE(?5, unixepoch('subsec') * 1000)`
export const uploadScope = (target: UploadTarget) => ('document' in target ? target.instance : target.context)

export const uploadNotFound = () => new ArtefactError('not_found', 'Stored upload not found for this file')

type Admission = { memberId: string; slug: string; target: UploadTarget; uploaded: Receipt[] }

type Attempt = { epoch: number; admittedAt: number }
// What the publication's batch takes from `stageFiles`. Without inline files there is no attempt to keep:
// the batch judges the receipts at the commit.
export type StagedFiles = Partial<Attempt> & { newFiles: ArtefactFile[] }

// Reads the epoch, D1's clock, then every receipt in one transaction.
async function admit(db: D1Database, { memberId, slug, target, uploaded }: Admission) {
  const snapshot = db.prepare(
    "SELECT epoch, unixepoch('subsec') * 1000 AS admittedAt FROM blob_purge_epoch WHERE singleton = 1",
  )
  const receipts = receiptChunks(uploaded).map((chunk) =>
    db
      .prepare(`SELECT 1 FROM json_each(?1) AS entry LEFT JOIN uploads AS u ON ${usableUploadSql(target)}
        WHERE u.upload_id IS NULL LIMIT 1`)
      .bind(
        chunk,
        slug,
        memberId,
        uploadScope(target),
        null,
        ...('document' in target ? [target.document] : []),
      ),
  )
  const [taken, ...unusable] = await db.batch<Attempt>([snapshot, ...receipts])
  if (unusable.some(({ results }) => results.length)) throw uploadNotFound()
  return taken.results[0]
}

// Stores the inline files ahead of the publication's batch, which rechecks `epoch`. `limit` bounds the new
// blobs, or every distinct file with `counted`, when the author must not learn which ones Forge already
// holds in a document they may not see. Every receipt is admitted first, on D1's clock, or nothing is stored.
// The batch keeps that instant, retries included, so the hour ending while the files are stored refuses
// nothing, and `epoch` still refuses once a purge may have taken a receipt's bytes. The batch judges the rest
// again: storage and D1 share no transaction, so a publication it refuses may leave unreferenced blobs.
export async function stageFiles(
  db: D1Database,
  blobs: R2Bucket,
  pending: PendingFile[],
  limit: number,
  counted: 'new' | 'every',
  admission: Admission,
): Promise<StagedFiles> {
  // Snapshot before storage: a claim that came and went since dedup still invalidates this write.
  const attempt = await admit(db, admission)
  if (!attempt) throw new Error('Missing blob purge epoch')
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
  return { ...attempt, newFiles }
}
