import type { Runtime } from '../config'
import type { QuoteOrigin } from '../reading-room/quote-text'
import type { ArtefactFile, ArtefactHead } from './artefact-head'
import { blobText } from './blobs'
import type { StoredCommentTarget } from './comment-input'
import { maxDocumentBytes, namesOnePassage, quotedText } from './quote-origin'

type QuotedThread = { id: string; revision: number; target: StoredCommentTarget | null }
type Source = Omit<ArtefactFile, 'path'> & {
  revision: number
  asked: string | null
  current: string | null
  shown: string
}

// All the documents one page of comments may read, one after the other.
const maxSourceBytes = 4 * maxDocumentBytes

// What the revision each quote was posted on says about it, for the viewer's page of threads only. A
// quote without an answer has no proof left: its revision is no longer retained, or its document does
// not hold the text once in its context or is too large. The answer never carries text of that revision.
export async function commentOrigins(
  { env: { DB: db, BLOBS: blobs }, config }: Runtime,
  head: ArtefactHead,
  threads: readonly QuotedThread[],
): Promise<Record<string, QuoteOrigin>> {
  const key = (revision: number, path: string | null | undefined) => JSON.stringify([revision, path ?? null])
  const quoted = threads.filter(({ revision, target }) => target?.quote && revision < head.revision)
  if (!quoted.length) return {}
  const { results } = await db
    .prepare(`WITH asked AS (
        SELECT json_extract(value, '$[0]') AS revision, json_extract(value, '$[1]') AS path FROM json_each(?3)
      ) SELECT q.revision, q.path AS asked, f.size, f.content_type AS type, f.sha256, shown.sha256 AS current,
        shown.content_type AS shown
      FROM asked q
      JOIN revisions r ON r.artefact_id = ?1 AND r.number = q.revision AND r.number > ?2 - ?4
      JOIN revisions h ON h.artefact_id = ?1 AND h.number = ?2
      JOIN files f ON f.artefact_id = ?1 AND f.revision = r.number
        AND f.path = COALESCE(q.path, r.entry_path, 'index.html')
      LEFT JOIN files shown ON shown.artefact_id = ?1 AND shown.revision = ?2
        AND shown.path = COALESCE(q.path, h.entry_path, 'index.html')`)
    .bind(
      head.id,
      head.revision,
      `[${[...new Set(quoted.map(({ revision, target }) => key(revision, target?.path)))].join()}]`,
      config.revisionRetention,
    )
    .all<Source>()
  const sources = new Map(results.map((source) => [key(source.revision, source.asked), source]))
  const byDocument = new Map<string, { source: Source; threads: QuotedThread[] }>()
  const origins: Record<string, QuoteOrigin> = {}
  for (const thread of quoted) {
    const source = sources.get(key(thread.revision, thread.target?.path))
    // A document the head no longer has orphans its threads without a proof.
    if (!source || source.current === null) continue
    // A browser reads the same bytes differently under another media type or charset.
    if (source.sha256 === source.current && source.type === source.shown) origins[thread.id] = 'same'
    else {
      const document = JSON.stringify([source.sha256, source.type])
      const entry = byDocument.get(document)
      if (entry) entry.threads.push(thread)
      else byDocument.set(document, { source, threads: [thread] })
    }
  }
  let bytes = 0
  for (const { source, threads } of byDocument.values()) {
    if (source.size > maxDocumentBytes || bytes + source.size > maxSourceBytes) continue
    bytes += source.size
    const document = await readQuotedText(blobs, source)
    if (document === null) continue
    for (const { id, target } of threads)
      if (namesOnePassage(document, target as StoredCommentTarget)) origins[id] = 'unique'
  }
  return origins
}

// Without a readable source the comments still list, and their quotes have no proof.
async function readQuotedText(blobs: R2Bucket, source: Source): Promise<string | null> {
  if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(source.type)) return null
  const charset = /;\s*charset\s*=\s*"?([^\s;"]+)/i.exec(source.type)?.[1]
  if (charset && !/^utf-?8$/i.test(charset)) return null
  try {
    const { text } = await blobText(blobs, source)
    return text === undefined ? null : quotedText(text)
  } catch {
    console.error('Forge could not read the source of a quote')
    return null
  }
}
