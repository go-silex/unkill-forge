import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql } from './artefact-access'
import type { CommentScope, CommentStatus, StoredCommentTarget } from './comment-input'
import type { Member } from './index'

// Both adapters enter through the live canonical policy: no anonymous or share-link access.
export const readableCommentArtefactSql = `SELECT * FROM (
  SELECT a.id, a.current_revision AS revision, reader.affiliation, `.concat(
  accessRankSql('a', '?1'),
  ` AS rank FROM artefacts a JOIN members reader ON reader.id = ?1
    WHERE a.slug = ?2 AND a.deleted_at IS NULL
  ) WHERE rank > 0`,
)

// `facts` is a bound parameter slot, never request text. Affiliation and rank come only from it.
export function delegatedReadableCommentArtefactSql(facts: string) {
  return `SELECT * FROM (
  SELECT a.id, a.current_revision AS revision, json_extract(`.concat(
    facts,
    `, '$.affiliation') AS affiliation, `,
    accessRankSql('a', '?1', facts),
    ` AS rank FROM artefacts a
    WHERE a.slug = ?2 AND a.deleted_at IS NULL
  ) WHERE rank > 0`,
  )
}

export const commentVisibleSql = "(c.scope = 'shared' OR a.affiliation = 'internal')"
export const commentCapacitySql =
  '(SELECT COUNT(*) FROM comments quota WHERE quota.artefact_id = a.id AND quota.deleted_at IS NULL) < 2000'

export function commentReadableSql(facts: string | undefined) {
  return 'WITH readable AS ('.concat(
    facts === undefined ? readableCommentArtefactSql : delegatedReadableCommentArtefactSql(facts),
    ') ',
  )
}

export function bindCommentActor(statement: D1PreparedStatement, actor: Actor, values: unknown[]) {
  const facts = isDelegated(actor) ? actorFacts(actor) : undefined
  return facts === undefined
    ? statement.bind(actor.id, ...values)
    : statement.bind(actor.id, ...values, facts)
}

// A delegated refusal changes nothing, so these nulls abort the batch and roll the reference back.
export function commentRefusal(db: D1Database) {
  return db.prepare(
    'INSERT INTO audit_log (id, at, action, detail_json) SELECT NULL, NULL, NULL, NULL WHERE changes() = 0',
  )
}

export const commentColumns = `c.id, c.parent_id, c.scope, c.author_id, author.name AS author_name,
  author.kind AS author_kind, c.body, c.target_json, c.revision, c.created_at, c.edited_at,
  c.status, c.resolved_by, resolver.name AS resolver_name, resolver.kind AS resolver_kind, c.resolved_at`

export const commentAuthorJoins = `LEFT JOIN members author ON author.id = c.author_id
  LEFT JOIN members resolver ON resolver.id = c.resolved_by`

type Kind = Member['kind']
export type CommentRow = {
  id: string
  parent_id: string | null
  scope: CommentScope
  author_id: string
  author_name: string
  author_kind: Kind
  body: string | null
  target_json: string | null
  revision: number
  created_at: number
  edited_at: number | null
} & (
  | {
      status: 'resolved'
      resolved_by: string
      resolver_name: string
      resolver_kind: Kind
      resolved_at: number
    }
  | { status: 'open' | null; resolved_by: null; resolver_name: null; resolver_kind: null; resolved_at: null }
)

type CommentLocation = {
  id: string
  scope: CommentScope
  target: StoredCommentTarget | null
  revision: number
  createdAt: number
}
type DisplayMember = { id: string; name: string; kind: Kind }
type LiveComment = CommentLocation & {
  parentId: string | null
  author: DisplayMember
  body: string
  editedAt: number | null
}
export type CommentView =
  | (LiveComment & { status?: never })
  | (LiveComment & { status: CommentStatus; resolvedBy: DisplayMember | null; resolvedAt: number | null })
  | (CommentLocation & { deleted: true; status: CommentStatus })

function displayMember(id: string, name: string, kind: Kind): DisplayMember {
  const at = name.indexOf('@')
  return { id, name: at === -1 ? name : name.slice(0, at), kind }
}

export function commentView(row: CommentRow): CommentView {
  const target = row.target_json === null ? null : (JSON.parse(row.target_json) as StoredCommentTarget)
  const base = { id: row.id, scope: row.scope, target, revision: row.revision, createdAt: row.created_at }
  if (row.body === null) return { ...base, deleted: true as const, status: row.status as CommentStatus }
  const comment = {
    ...base,
    parentId: row.parent_id,
    author: displayMember(row.author_id, row.author_name, row.author_kind),
    body: row.body,
    editedAt: row.edited_at,
  }
  if (row.status === null) return comment
  return {
    ...comment,
    status: row.status,
    resolvedBy:
      row.status === 'resolved' ? displayMember(row.resolved_by, row.resolver_name, row.resolver_kind) : null,
    resolvedAt: row.resolved_at,
  }
}
