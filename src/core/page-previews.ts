import type { Runtime } from '../config'
import { actorFacts, isDelegated } from './actor-projection'
import { accessRankSql } from './artefact-access'
import {
  galleryPreviewSlugs,
  headCoverSql,
  maxPreviewSlugs,
  previewPaths,
  previewPrefix,
  revisionCover,
} from './gallery-previews'
import { type BrowserSession, hashSecret, randomSecret } from './index'
import type { OperationContext } from './operation'

// The approved lifetime of a delegated page's cover (#337): one use, at most 60 seconds after the
// page's decision, never renewed. A later image needs a new page and a new decision.
export const pagePreviewMs = 60_000
const token = /^[A-Za-z0-9_-]{43}$/
export const pagePreviewParam = 'use'

export type PreviewHead = { id: string; slug: string; revision: number }

// The heads the page shows at the revision it shows, still live and still readable by the page's
// facts (`?4` actor, `?5` facts), each with a cover. `generated` records whether the generated
// JPEG was part of the decision, so a cover captured later never answers for it.
const issueSql = [
  'WITH',
  previewPaths,
  ', preview_heads AS (',
  "SELECT a.id, a.current_revision, json_extract(page.value, '$[1]') AS token_hash",
  "FROM json_each(?1) AS page CROSS JOIN artefacts AS a ON a.id = json_extract(page.value, '$[0]')",
  "WHERE a.current_revision = json_extract(page.value, '$[2]') AND a.deleted_at IS NULL AND",
  accessRankSql('a', '?4', '?5'),
  '>= 1)',
  'INSERT INTO page_previews',
  '(token_hash, session_hash, operation_id, artefact_id, revision, generated, expires_at)',
  'SELECT a.token_hash, ?2, ?3, a.id, a.current_revision,',
  headCoverSql.generated,
  ', ?6 FROM preview_heads AS a WHERE',
  headCoverSql.publisher,
  'OR',
  headCoverSql.generated,
  'RETURNING token_hash AS hash',
].join(' ')

// Expired continuations go in pages at least as large as one page's issue. Expiry itself is
// enforced on every use, independently of this cleanup.
const purgeSql = [
  'DELETE FROM page_previews WHERE rowid IN (SELECT rowid FROM page_previews',
  'WHERE expires_at <= ?1 ORDER BY expires_at LIMIT',
  String(maxPreviewSlugs),
  ')',
].join(' ')

// The cover address of each shown head, in order, as decided by the page's operation; `undefined`
// without a cover. A document shown twice gets two addresses, because each one works once.
// Standalone, the member's browser asks for each cover with its session, as before. Delegated, each
// address carries a one-use continuation bound to this session, operation, artefact, revision and
// cover: delivery makes no lookup, and a withdrawal after this decision does not take it back.
export async function pagePreviews(
  runtime: Runtime,
  session: BrowserSession,
  operation: OperationContext,
  shown: readonly PreviewHead[],
): Promise<(string | undefined)[]> {
  const pages = []
  for (let start = 0; start < shown.length; start += maxPreviewSlugs)
    pages.push(issuePreviews(runtime, session, operation, shown.slice(start, start + maxPreviewSlugs)))
  return (await Promise.all(pages)).flat()
}

async function issuePreviews(
  runtime: Runtime,
  session: BrowserSession,
  { actor, operationId }: OperationContext,
  heads: readonly PreviewHead[],
): Promise<(string | undefined)[]> {
  if (!isDelegated(actor)) {
    const covered = await galleryPreviewSlugs(
      runtime,
      heads.map(({ slug }) => slug),
      actor,
    )
    return heads.map(({ slug }) => (covered.has(slug) ? `${previewPrefix}${slug}` : undefined))
  }
  if (!operationId) throw new Error('A delegated page binds its covers to its operation')
  const tokens = heads.map(() => randomSecret())
  const hashes = await Promise.all(tokens.map(hashSecret))
  const db = runtime.env.DB
  const now = Date.now()
  const [, issued] = await db.batch<{ hash: string }>([
    db.prepare(purgeSql).bind(now),
    db
      .prepare(issueSql)
      .bind(
        JSON.stringify(heads.map(({ id, revision }, i) => [id, hashes[i], revision])),
        session.idHash,
        operationId,
        actor.id,
        actorFacts(actor),
        now + pagePreviewMs,
      ),
  ])
  const issuedHashes = new Set(issued.results.map(({ hash }) => hash))
  return heads.map(({ slug }, i) =>
    issuedHashes.has(hashes[i])
      ? `${previewPrefix}${slug}?${new URLSearchParams({ [pagePreviewParam]: tokens[i] })}`
      : undefined,
  )
}

// One use of a continuation by the session it was issued to, before it expires, whatever happens
// next: the row is deleted atomically, so simultaneous requests get it at most once. The clock is
// read again once the delete has completed, so a claim that finished at or after the cutoff is
// refused even if the request arrived before it. Then the artefact must still be live under the
// requested slug at that revision. The answer is only the cover of that revision, in the
// catalogue order with raster validation.
export async function takePagePreview(
  runtime: Runtime,
  use: { token: string | null; sessionHash: string; slug: string; head: boolean },
) {
  if (use.token === null || !token.test(use.token)) return null
  const db = runtime.env.DB
  const tokenHash = await hashSecret(use.token)
  const now = Date.now()
  const taken = await db
    .prepare(`DELETE FROM page_previews
      WHERE token_hash = ?1 AND session_hash = ?2 AND expires_at > ?3
      AND EXISTS (SELECT 1 FROM sessions AS s JOIN members AS m ON m.id = s.member_id
        WHERE s.id_hash = ?2 AND s.expires_at > ?3 AND s.revoked_at IS NULL
        AND m.status <> 'removed' AND s.generation = m.generation)
      RETURNING artefact_id AS id, revision, generated, expires_at AS expiresAt`)
    .bind(tokenHash, use.sessionHash, now)
    .first<{ id: string; revision: number; generated: number; expiresAt: number }>()
  if (!taken || Date.now() >= taken.expiresAt) return null
  const live = await db
    .prepare(`SELECT 1 AS live FROM artefacts
      WHERE id = ?1 AND slug = ?2 AND current_revision = ?3 AND deleted_at IS NULL`)
    .bind(taken.id, use.slug, taken.revision)
    .first<number>('live')
  if (live === null) return null
  return revisionCover(runtime, taken.id, taken.revision, use.head, taken.generated === 1)
}
