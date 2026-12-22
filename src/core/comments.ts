import { base64url } from 'jose'
import { z } from 'zod'
import { type Actor, actorFacts } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { type ArtefactHead, checkSlug, decodeCursor } from './artefact-head'
import type { listCommentsInput } from './comment-input'
import {
  type CommentRow,
  type CommentView,
  commentAuthorJoins,
  commentColumns,
  commentView,
  readableCommentArtefactSql,
} from './comment-rows'

const pageSize = 50
const cursorSchema = z.tuple([
  z.string(),
  z.string().nullable(),
  z.union([z.string(), z.int()]).nullable(),
  z.string().nullable(),
  z.int().nonnegative(),
  z.string(),
])
type Thread = CommentView & { replies: CommentView[] }
type PageRow = { page_artefact_id: string } & (CommentRow | { id: null })
const pageTail = `), live_roots AS (
    SELECT DISTINCT coalesce(c.parent_id, c.id) AS id
    FROM artefact a JOIN comments c ON c.artefact_id = a.id
    WHERE c.deleted_at IS NULL AND (a.affiliation = 'internal' OR c.scope = 'shared')
      AND (?8 IS NULL OR a.id = ?8)
  ), page AS (
    SELECT c.id, c.created_at FROM live_roots r JOIN comments c ON c.id = r.id
    WHERE (?3 IS NULL OR c.status = ?3)
      AND (?4 IS NULL OR CASE typeof(?4)
        WHEN 'text' THEN json_extract(c.target_json, '$.slide.key')
        ELSE json_extract(c.target_json, '$.slide.index') END = ?4)
      AND (?5 IS NULL OR c.scope = ?5) AND (c.created_at, c.id) > (?6, ?7)
    ORDER BY c.created_at, c.id LIMIT ?9 + 1
  ), visible AS (
    SELECT id FROM page
    UNION ALL SELECT reply.id FROM (SELECT id FROM page ORDER BY created_at, id LIMIT ?9) root
    JOIN comments reply ON reply.parent_id = root.id AND reply.deleted_at IS NULL
  ) SELECT a.id AS page_artefact_id, `.concat(
  commentColumns,
  ` FROM artefact a LEFT JOIN visible v ON true LEFT JOIN comments c ON c.id = v.id `,
  commentAuthorJoins,
  ' ORDER BY c.parent_id IS NOT NULL, c.created_at, c.id',
)
const sql = 'WITH artefact AS ('.concat(readableCommentArtefactSql(false, 10), pageTail)
const delegatedSql = 'WITH artefact AS ('.concat(readableCommentArtefactSql(true, 10), pageTail)

export async function listComments(
  db: D1Database,
  actor: Actor,
  input: z.output<typeof listCommentsInput>,
  expectedId?: string,
) {
  const { slug, cursor } = input
  const status = input.status ?? null
  const slide = input.slide ?? null
  const scope = input.scope ?? null
  checkSlug(slug)
  const after = cursor === undefined ? null : decodeCursor(cursor, cursorSchema)
  if (after && (after[1] !== status || after[2] !== slide || after[3] !== scope)) {
    throw new ArtefactError('invalid_input', 'Use the same comment filters as on the previous page')
  }
  // The left join distinguishes an accessible empty page from a denied or nonexistent artefact.
  const facts = actorFacts(actor)
  const bound = [
    actor.id,
    slug,
    status,
    slide,
    scope,
    after?.[4] ?? -1,
    after?.[5] ?? '',
    after?.[0] ?? null,
    pageSize,
    expectedId ?? null,
  ]
  const { results } = await db
    .prepare(facts === undefined ? sql : delegatedSql)
    .bind(...bound, ...(facts === undefined ? [] : [facts]))
    .all<PageRow>()
  const artefactId = results[0]?.page_artefact_id
  if (artefactId === undefined) throw new ArtefactError('not_found', 'Artefact not found')
  if (after && after[0] !== artefactId) {
    throw new ArtefactError('invalid_input', 'Use the comment cursor for this artefact')
  }

  const threads = new Map<string, Thread>()
  let last: CommentRow | undefined
  let nextCursor: string | undefined
  for (const row of results) {
    if (row.id === null) break
    if (row.parent_id !== null) {
      threads.get(row.parent_id)?.replies.push(commentView(row))
    } else if (threads.size < pageSize) {
      threads.set(row.id, { ...commentView(row), replies: [] })
      last = row
    } else if (last) {
      nextCursor = base64url.encode(
        JSON.stringify([artefactId, status, slide, scope, last.created_at, last.id]),
      )
    }
  }
  return { threads: [...threads.values()], ...(nextCursor === undefined ? {} : { nextCursor }) }
}

// Only consider targets from the viewer's filtered page, never all comments on the artefact.
export async function missingCommentPaths(db: D1Database, head: ArtefactHead, threads: readonly Thread[]) {
  const paths = new Set<string>()
  for (const { target } of threads) {
    if (target?.path) paths.add(target.path)
  }
  if (!paths.size) return []
  const { results } = await db
    .prepare(`SELECT value AS path FROM json_each(?3)
      WHERE value NOT IN (SELECT path FROM files WHERE artefact_id = ?1 AND revision = ?2)`)
    .bind(head.id, head.revision, JSON.stringify([...paths]))
    .all<{ path: string }>()
  return results.map(({ path }) => path)
}
