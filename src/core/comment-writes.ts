import type { z } from 'zod'
import { ArtefactError, CommentRateLimitError } from './artefact-error'
import { checkSlug } from './artefact-head'
import {
  type addCommentInput,
  checkCommentBody,
  type deleteCommentInput,
  type editCommentInput,
  encodeCommentTarget,
  type replyCommentInput,
  type setCommentStatusInput,
} from './comment-input'
import {
  type CommentRow,
  commentAuthorJoins,
  commentColumns,
  commentView,
  readableCommentArtefactSql,
} from './comment-rows'

// All interpolated SQL fragments are fixed application constants; request values are bound.
const now = "CAST(unixepoch('subsec') * 1000 AS INTEGER)"
const readable = 'WITH readable AS ('.concat(readableCommentArtefactSql, ') ')
const visible = "(c.scope = 'shared' OR a.affiliation = 'internal')"
const capacity =
  '(SELECT COUNT(*) FROM comments quota WHERE quota.artefact_id = a.id AND quota.deleted_at IS NULL) < 2000'
const rate =
  "(SELECT COUNT(*) FROM audit_log quota WHERE quota.member_id = ?1 AND quota.action = 'comment.create' AND quota.at > " +
  now +
  ' - 600000 AND quota.at <= ' +
  now +
  ') < 30'

type Diagnostic = {
  affiliation: 'internal' | 'external'
  rank: number
  commentId: string | null
  parentId: string | null
  authorId: string | null
  full: number
}
type Operation = 'create' | 'reply' | 'edit' | 'status' | 'delete'

function audit(db: D1Database, memberId: string, id: string, operation: Operation) {
  const action = operation === 'reply' ? 'create' : operation
  return db
    .prepare(
      `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT ?1, CASE WHEN ?4 = 'create' THEN c.created_at ELSE ` +
        now +
        ` END, ?2, 'comment.' || ?4, c.artefact_id,
      CASE WHEN ?4 = 'create' THEN json_object('id', c.id, 'parentId', c.parent_id, 'scope', c.scope)
        WHEN ?4 = 'status' THEN json_object('id', c.id, 'status', c.status)
        ELSE json_object('id', c.id) END
    FROM comments c WHERE c.id = ?3 AND changes() = 1`,
    )
    .bind(crypto.randomUUID(), memberId, id, action)
}

function diagnosis(db: D1Database, memberId: string, slug: string, id: string | null, posting: boolean) {
  return db
    .prepare(
      readable +
        `SELECT a.affiliation, a.rank, c.id AS commentId, c.parent_id AS parentId,
    c.author_id AS authorId, CASE WHEN ?4 THEN NOT ` +
        capacity +
        ` ELSE 0 END AS full FROM readable a
    LEFT JOIN comments c ON c.id = ?3 AND c.artefact_id = a.id AND c.deleted_at IS NULL AND ` +
        visible +
        ' WHERE changes() = 0',
    )
    .bind(memberId, slug, id, posting ? 1 : 0)
}

function projection(db: D1Database, id: string) {
  // Only the audited mutation can open this projection, in the same transaction.
  return db
    .prepare(
      'SELECT ' +
        commentColumns +
        ' FROM comments c ' +
        commentAuthorJoins +
        ' WHERE c.id = ? AND c.deleted_at IS NULL AND changes() = 1',
    )
    .bind(id)
}

function failed(operation: Operation, row: Diagnostic | undefined, memberId: string, scope?: string): never {
  if (!row || (operation !== 'create' && !row.commentId)) {
    throw new ArtefactError('not_found', 'Comment or artefact not found')
  }
  if (operation === 'create' && row.affiliation === 'external' && scope === 'internal') {
    throw new ArtefactError('forbidden', 'Internal comments require internal membership')
  }
  if (operation === 'status' && row.parentId !== null) {
    throw new ArtefactError('invalid_input', 'Only a root comment has a status')
  }
  if (
    (operation === 'edit' && row.authorId !== memberId) ||
    (operation === 'delete' && row.authorId !== memberId && row.rank < 3) ||
    (operation === 'status' && row.authorId !== memberId && row.rank < 2)
  ) {
    throw new ArtefactError('forbidden', 'Comment change is not permitted')
  }
  if (operation === 'create' || operation === 'reply') {
    if (row.full) throw new ArtefactError('too_large', 'The comment limit has been reached')
    throw new CommentRateLimitError()
  }
  throw new ArtefactError('not_found', 'Comment or artefact not found')
}

async function execute(
  db: D1Database,
  memberId: string,
  slug: string,
  id: string,
  targetId: string | null,
  operation: Operation,
  mutation: D1PreparedStatement,
  scope?: string,
) {
  const [changed, , diagnostic, result] = await db.batch([
    mutation,
    audit(db, memberId, id, operation),
    diagnosis(db, memberId, slug, targetId, operation === 'create' || operation === 'reply'),
    projection(db, id),
  ])
  if (changed.meta.changes !== 1)
    failed(operation, diagnostic.results[0] as Diagnostic | undefined, memberId, scope)
  return result.results[0] as CommentRow
}

export async function addComment(db: D1Database, memberId: string, input: z.output<typeof addCommentInput>) {
  checkSlug(input.slug)
  const body = checkCommentBody(input.body)
  const target = encodeCommentTarget(input.target)
  const id = crypto.randomUUID()
  const mutation = db
    .prepare(
      readable +
        `INSERT INTO comments
    (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at)
    SELECT ?3, a.id, a.revision, ?1, NULL,
      COALESCE(?6, CASE WHEN a.affiliation = 'internal' THEN 'internal' ELSE 'shared' END), ?5, ?4, 'open', ` +
        now +
        `
    FROM readable a WHERE (a.affiliation = 'internal' OR COALESCE(?6, 'shared') = 'shared')
      AND ` +
        capacity +
        ' AND ' +
        rate,
    )
    .bind(memberId, input.slug, id, body, target, input.scope ?? null)
  return commentView(await execute(db, memberId, input.slug, id, null, 'create', mutation, input.scope))
}

export async function replyComment(
  db: D1Database,
  memberId: string,
  input: z.output<typeof replyCommentInput>,
) {
  checkSlug(input.slug)
  const body = checkCommentBody(input.body)
  const id = crypto.randomUUID()
  const mutation = db
    .prepare(
      readable +
        `INSERT INTO comments
    (id, artefact_id, revision, author_id, parent_id, scope, target_json, body, status, created_at)
    SELECT ?4, a.id, a.revision, ?1, COALESCE(c.parent_id, c.id), c.scope, NULL, ?5, NULL, ` +
        now +
        `
    FROM readable a JOIN comments c ON c.artefact_id = a.id
    WHERE c.id = ?3 AND c.deleted_at IS NULL AND ` +
        visible +
        ' AND ' +
        capacity +
        ' AND ' +
        rate,
    )
    .bind(memberId, input.slug, input.id, id, body)
  return commentView(await execute(db, memberId, input.slug, id, input.id, 'reply', mutation))
}

export async function editComment(
  db: D1Database,
  memberId: string,
  input: z.output<typeof editCommentInput>,
) {
  checkSlug(input.slug)
  const body = checkCommentBody(input.body)
  const mutation = db
    .prepare(
      readable +
        'UPDATE comments AS c SET body = ?4, edited_at = ' +
        now +
        `
    WHERE c.id = ?3 AND c.deleted_at IS NULL AND c.author_id = ?1
      AND EXISTS (SELECT 1 FROM readable a WHERE a.id = c.artefact_id AND ` +
        visible +
        ')',
    )
    .bind(memberId, input.slug, input.id, body)
  return commentView(await execute(db, memberId, input.slug, input.id, input.id, 'edit', mutation))
}

export async function setCommentStatus(
  db: D1Database,
  memberId: string,
  input: z.output<typeof setCommentStatusInput>,
) {
  checkSlug(input.slug)
  const mutation = db
    .prepare(
      readable +
        `UPDATE comments AS c SET status = ?4,
      resolved_by = CASE WHEN ?4 = 'resolved' THEN ?1 ELSE NULL END,
      resolved_at = CASE WHEN ?4 = 'resolved' THEN ` +
        now +
        ` ELSE NULL END
    WHERE c.id = ?3 AND c.deleted_at IS NULL AND c.parent_id IS NULL
      AND EXISTS (SELECT 1 FROM readable a WHERE a.id = c.artefact_id AND ` +
        visible +
        `
        AND (c.author_id = ?1 OR a.rank >= 2))`,
    )
    .bind(memberId, input.slug, input.id, input.status)
  return commentView(await execute(db, memberId, input.slug, input.id, input.id, 'status', mutation))
}

export async function deleteComment(
  db: D1Database,
  memberId: string,
  input: z.output<typeof deleteCommentInput>,
) {
  checkSlug(input.slug)
  const mutation = db
    .prepare(
      readable +
        'UPDATE comments AS c SET body = NULL, deleted_at = ' +
        now +
        `, deleted_by = ?1
    WHERE c.id = ?3 AND c.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM readable a WHERE a.id = c.artefact_id AND ` +
        visible +
        `
        AND (c.author_id = ?1 OR a.rank >= 3))`,
    )
    .bind(memberId, input.slug, input.id)
  await execute(db, memberId, input.slug, input.id, input.id, 'delete', mutation)
  return {}
}
