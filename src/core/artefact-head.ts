import { base64url } from 'jose'
import type { z } from 'zod'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import {
  type ArtefactAccess,
  accessRankSql,
  activeInternalSql,
  ownsSql,
  requireArtefactAccess,
  requireMember,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import { isArtefactTag } from './artefact-tags'

export type Visibility = 'private' | 'public'
export type ArtefactFile = { path: string; size: number; type: string; sha256: string }

export type ArtefactHead = {
  id: string
  title: string
  revision: number
  updatedAt: number
  deletedAt: number | null
  archivedAt: number | null
  rank: number
  canTransfer: number
}

export function decodeCursor<S extends z.ZodType>(cursor: string, schema: S): z.output<S> {
  try {
    // Forge's longest cursor is a file tuple containing a path of at most 512 UTF-16 code units.
    if (cursor.length > 4096) throw new Error('Cursor length exceeds limit')
    return schema.parse(JSON.parse(new TextDecoder().decode(base64url.decode(cursor))))
  } catch {
    throw new ArtefactError('invalid_input', 'Invalid cursor; use the cursor returned by Forge')
  }
}

export const artefactTitleMaxLength = 200
export const artefactSlug = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

export function checkSlug(slug: string) {
  if (!artefactSlug.test(slug)) {
    throw new ArtefactError(
      'invalid_input',
      'Invalid slug; use 1–64 lowercase letters, digits or internal hyphens',
    )
  }
}

export function checkTag(tag: string) {
  if (!isArtefactTag(tag))
    throw new ArtefactError(
      'invalid_input',
      'Invalid tag; use 1–32 lowercase letters, digits or internal hyphens',
    )
}

export function normaliseTags(tags: string[]) {
  const unique = new Set<string>()
  for (const tag of tags) {
    if (unique.has(tag)) continue
    checkTag(tag)
    unique.add(tag)
    if (unique.size > 10) throw new ArtefactError('invalid_input', 'An artefact can have at most 10 tags')
  }
  return [...unique].sort()
}

export function checkPath(path: string) {
  if (
    !/^.{1,512}$/su.test(path) ||
    !path.isWellFormed() ||
    /[\\\p{Cc}]/u.test(path) ||
    path.split('/').some((segment) => !segment || segment.startsWith('.'))
  ) {
    throw new ArtefactError(
      'invalid_input',
      'Invalid path; use a relative POSIX path without hidden or empty segments',
    )
  }
}

export function conflict(currentRevision: number) {
  return new ArtefactError('conflict', 'The artefact head has changed', { currentRevision })
}

export function checkRevision(expected: number | undefined, current: number) {
  if (expected !== undefined && expected !== current) throw conflict(current)
}

// Expressions are fixed query aliases and parameter slots, never request input.
// With `facts`, the operation's facts replace the local row.
export function liveAdminSql(memberId: string, facts?: string) {
  if (facts !== undefined)
    return `(${activeInternalSql(memberId, facts)} AND json_extract(${facts}, '$.admin'))`
  return `EXISTS (SELECT 1 FROM members artefact_admin WHERE artefact_admin.id = ${memberId}
    AND artefact_admin.status = 'active' AND artefact_admin.affiliation = 'internal' AND artefact_admin.role = 'admin')`
}

// The active internal owner, delegated only while attached to the artefact's context, or
// a current admin; never another Manager, nor a group's administrator.
export function canTransferSql(artefact: string, memberId: string, facts?: string) {
  const owns = ownsSql(artefact, memberId, facts)
  return `((${owns} AND ${activeInternalSql(memberId, facts)}) OR ${liveAdminSql(memberId, facts)})`
}

// The actor in a guarded statement: its rank and administration, read from the member at parameter `at`
// and, delegated, its facts at the next one; its internal affiliation; and its statements that must run
// first in the batch.
export function guardedActor(actor: Actor, artefact: string, at: number) {
  const facts = actorFacts(actor)
  const member = `?${at}`
  const parameter = facts === undefined ? undefined : `?${at + 1}`
  return {
    rank: accessRankSql(artefact, member, parameter),
    admin: liveAdminSql(member, parameter),
    internal: activeInternalSql(member, parameter),
    values: facts === undefined ? [actor.id] : [actor.id, facts],
    first: isDelegated(actor) ? [actor.delegated.ensure] : [],
  }
}

const headColumns =
  'SELECT id, title, current_revision AS revision, updated_at AS updatedAt, deleted_at AS deletedAt, archived_at AS archivedAt, CASE WHEN a.deleted_at IS NULL THEN '
const standaloneHead = headColumns.concat(
  accessRankSql('a', '?2'),
  ' ELSE 0 END AS rank, CASE WHEN a.deleted_at IS NOT NULL THEN ',
  canTransferSql('a', '?2'),
  ' ELSE 0 END AS canTransfer FROM artefacts a WHERE slug = ?1',
)
// Delegated, the operation's facts decide both.
const delegatedHead = headColumns.concat(
  accessRankSql('a', '?2', '?3'),
  ' ELSE 0 END AS rank, CASE WHEN a.deleted_at IS NOT NULL THEN ',
  canTransferSql('a', '?2', '?3'),
  ' ELSE 0 END AS canTransfer FROM artefacts a WHERE slug = ?1',
)

// The head of a slug as the actor ranks it: standalone the local member, delegated the operation's facts.
export function head(db: D1Database, slug: string, actor: Actor) {
  const facts = actorFacts(actor)
  return (
    facts === undefined
      ? db.prepare(standaloneHead).bind(slug, actor.id)
      : db.prepare(delegatedHead).bind(slug, actor.id, facts)
  ).first<ArtefactHead>()
}

export const noDocument = 'none'

// The document a slug named when a slug-only request arrived, before its lookup: passed as the
// expected ID, a document that took the slug meanwhile is refused as a conflict. A slug that named
// nothing pins an ID no document has. Discloses nothing: only the later decision answers.
export async function arrivalId(db: D1Database, slug: string): Promise<string> {
  return (
    (await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')) ?? noDocument
  )
}

export function checkArtefactId(artefact: { id: string }, expectedId?: string) {
  if (expectedId !== undefined && artefact.id !== expectedId)
    throw new ArtefactError('conflict', 'The slug now belongs to a different artefact')
}

export async function liveHead(
  db: D1Database,
  actor: Actor,
  slug: string,
  minimum: ArtefactAccess,
  expectedId?: string,
) {
  requireMember(actor)
  checkSlug(slug)
  const artefact = await head(db, slug, actor)
  if (!artefact || artefact.deletedAt !== null) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(artefact.rank, minimum)
  checkArtefactId(artefact, expectedId)
  return artefact
}

export async function findFile(db: D1Database, id: string, revision: number, path: string) {
  const file = await db
    .prepare(`SELECT path, size, content_type AS type, sha256 FROM files
    WHERE artefact_id = ? AND revision = ? AND path = ?`)
    .bind(id, revision, path)
    .first<ArtefactFile>()
  // Files reference their revision, so a hit proves that the revision exists too.
  if (!file) throw new ArtefactError('not_found', 'File not found at that revision')
  return file
}

export function tooLarge(field: string, limit: number) {
  return new ArtefactError('too_large', `${field} exceeds the configured limit of ${limit}`)
}

export function diagnostic(error: unknown) {
  return error instanceof Error ? `${error.message} ${error.cause}` : ''
}
