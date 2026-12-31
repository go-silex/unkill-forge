import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import {
  type ArtefactAccess,
  accessLevel,
  accessRankSql,
  type InternalAccess,
  requireMember,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type GroupGrant, groupGrantsSql, parseGroupGrants } from './artefact-grants'
import {
  type ArtefactFile,
  canTransferSql,
  checkPath,
  checkRevision,
  checkSlug,
  decodeCursor,
  findFile,
  head,
  liveHead,
  type Visibility,
} from './artefact-head'
import { unpackArtefactTags } from './artefact-tags'
import {
  type AudienceLevel,
  type AudienceLevelRow,
  audienceLevel,
  audienceLevelColumns,
} from './audience-level'
import { blobText, textSlice } from './blobs'
import { trimLookahead } from './pagination'
import { entryUrl, revisionEntry } from './revision-entry'
import { notesPresenceSql } from './revision-notes'
import { shareLinkMetadata } from './share-management'
import type { ShareLinkMetadata } from './share-usage'

const fileCursor = z.tuple([z.uuid(), z.int().positive(), z.string()])
const revisionCursor = z.tuple([z.uuid(), z.int().positive()])
export const artefactOwnerColumns = `owner.id AS ownerId, owner.name AS ownerName,
  (owner.status = 'active' AND owner.affiliation = 'internal') AS ownerActive`

export type OwnerColumns = { ownerId: string; ownerName: string; ownerActive: number }
// `active` is a local fact. Delegated, it is omitted: Forge knows no other person's status.
export type ArtefactOwner = { id: string; name: string; active?: boolean }
type ListedArtefact = OwnerColumns & {
  id: string
  slug: string
  title: string
  visibility: Visibility
  revision: number
  updatedAt: number
  tagList: string | null
  rank: number
}
export function artefactOwner(
  { ownerId, ownerName, ownerActive }: OwnerColumns,
  delegated = false,
): ArtefactOwner {
  return { id: ownerId, name: ownerName, ...(!delegated && { active: !!ownerActive }) }
}
const tagsColumn = `(SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList`
const detailHead = `a.id, a.slug, a.title, a.visibility, a.current_revision AS revision,
        a.created_by AS createdBy, a.created_at AS createdAt, a.updated_at AS updatedAt,
        a.archived_at AS archivedAt, a.internal_access AS internalAccess, a.inherits_access AS inheritsAccess, `
// Delegated, only a Manager's detail counts the links.
const shareCount = (
  shown: string,
) => `CASE WHEN ${shown} THEN (SELECT COUNT(*) FROM share_links INDEXED BY share_links_active_artefact
        WHERE artefact_id = a.id AND revoked_at IS NULL) ELSE 0 END AS activeShareLinks`

function detailQuery(facts?: string) {
  const grants =
    facts === undefined
      ? 'CASE WHEN ?3 OR rank = 3 THEN '.concat(
          groupGrantsSql('a'),
          ' END AS grantsJson, CASE WHEN ?3 AND rank = 3 THEN ',
          groupGrantsSql('a', 'snapshot'),
          ' END AS grantSnapshot, ',
          shareCount('?3'),
        )
      : 'NULL AS grantsJson, NULL AS grantSnapshot, '.concat(shareCount('?3 AND rank = 3'))
  const transfer = '(?3 AND '.concat(canTransferSql('a', '?2', facts), ')')
  return 'SELECT a.*, '.concat(
    grants,
    ' FROM (SELECT ',
    detailHead,
    audienceLevelColumns('?2', facts),
    ', ',
    artefactOwnerColumns,
    ', ',
    tagsColumn,
    ', ',
    accessRankSql('a', '?2', facts),
    ' AS rank, ',
    transfer,
    ' AS canTransfer, ',
    notesPresenceSql(facts),
    ' AS hasNotes FROM artefacts a JOIN members owner ON owner.id = a.owner_id WHERE a.slug = ?1 AND a.deleted_at IS NULL) a WHERE rank > 0',
  )
}
const standaloneDetailsSql = detailQuery()
const delegatedDetailsSql = detailQuery('?4')

export type ArtefactDetails = Pick<
  ListedArtefact,
  'id' | 'slug' | 'title' | 'visibility' | 'revision' | 'updatedAt'
> & {
  createdBy: string
  createdAt: number
  // Only on an archived document, which no list shows.
  archivedAt?: number
  owner: ArtefactOwner
  access: ArtefactAccess
  tags: string[]
  files: Pick<ArtefactFile, 'path' | 'size' | 'type'>[]
  url: string
  // `hasGroups`: delegated, whether groups that this read cannot name hold access.
  audience?: { internalAccess?: InternalAccess; groups?: GroupGrant[]; hasGroups?: boolean }
  shareLinks?: (ShareLinkMetadata & { creator?: string })[]
  hasNotes?: boolean
  nextCursor?: string
  entryPath: string
  revisionMeta: { author: string; createdAt: number; fileCount: number; message: string | null } | null
  level: AudienceLevel
  // Absent in delegated mode: a document has no collective level.
  internalAccess?: InternalAccess
  // Delegated only: whether the ranks people hold in the document's context apply to it.
  inheritsAccess?: boolean
  groups: GroupGrant[]
  grantSnapshot: string | null
  activeShareLinks: number
  canTransfer: boolean
}

// The actor's access to one document now, or null when it is not theirs to read or no longer that document.
export async function currentAccess(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  expectedId: string,
) {
  const row = await head(db, slug, actor)
  return row?.id === expectedId ? accessLevel(row.rank) : null
}
export const canReadArtefact = async (...document: Parameters<typeof currentAccess>) =>
  (await currentAccess(...document)) !== null
export async function getArtefactDetails(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  slug: string,
  cursor?: string,
  ctx?: ExecutionContext,
  ui = true,
): Promise<ArtefactDetails> {
  requireMember(actor)
  checkSlug(slug)
  const facts = actorFacts(actor)
  // Publish commits tags, the head and the audience together; project them in one snapshot.
  const row = await db
    .prepare(facts === undefined ? standaloneDetailsSql : delegatedDetailsSql)
    .bind(slug, actor.id, Number(ui), ...(facts === undefined ? [] : [facts]))
    .first<
      ListedArtefact &
        AudienceLevelRow &
        Pick<ArtefactDetails, 'createdBy' | 'createdAt' | 'grantSnapshot'> & {
          archivedAt: number | null
          internalAccess: InternalAccess
          inheritsAccess: number
          canTransfer: number
          grantsJson: string | null
          activeShareLinks: number
          hasNotes: number | null
        }
    >()
  const access = row && accessLevel(row.rank)
  if (!row || !access) throw new ArtefactError('not_found', 'Artefact not found')
  const { id, revision, grantsJson } = row
  const internalAccess = isDelegated(actor) ? undefined : row.internalAccess
  const after = cursor === undefined ? null : decodeCursor(cursor, fileCursor)
  if (after && after[0] !== id)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different artefact')
  if (after) checkRevision(after[1], revision)
  const [page, path, shareLinks, revisionMeta] = await Promise.all([
    db
      .prepare(`SELECT path, size, content_type AS type FROM files
        WHERE artefact_id = ? AND revision = ? AND path > ? ORDER BY path LIMIT 201`)
      .bind(id, revision, after?.[2] ?? '')
      .all<Pick<ArtefactFile, 'path' | 'size' | 'type'>>(),
    revisionEntry(db, id, revision, { ctx }),
    access === 'manager' ? shareLinkMetadata(db, id, actor, ui) : undefined,
    ui
      ? db
          .prepare(`SELECT m.name AS author, r.created_at AS createdAt, r.message,
            (SELECT COUNT(*) FROM (SELECT 1 FROM files WHERE artefact_id = ?1 AND revision = ?2 LIMIT 201)) AS fileCount
            FROM revisions r JOIN members m ON m.id = r.created_by
            WHERE r.artefact_id = ?1 AND r.number = ?2`)
          .bind(id, revision)
          .first<NonNullable<ArtefactDetails['revisionMeta']>>()
      : null,
  ])
  if (!path) throw new Error('Artefact head has no entry file')
  const files = page.results
  const last = trimLookahead(files, 200)
  const delegated = facts !== undefined
  // Local group grants confer nothing on a delegated actor. An empty `audience.groups` would claim
  // the artefact has no grants, so a delegated manager only learns whether it has some.
  const groups = delegated || grantsJson === null ? [] : parseGroupGrants(grantsJson)
  return {
    id,
    slug: row.slug,
    title: row.title,
    visibility: row.visibility,
    revision,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.archivedAt === null ? {} : { archivedAt: row.archivedAt }),
    owner: artefactOwner(row, delegated),
    access,
    ...(delegated && { inheritsAccess: !!row.inheritsAccess }),
    tags: unpackArtefactTags(row.tagList),
    files,
    url: entryUrl(config.readOrigin, slug, path),
    ...(row.hasNotes === null ? {} : { hasNotes: !!row.hasNotes }),
    ...(access === 'manager'
      ? {
          audience: delegated ? {} : { internalAccess, groups },
          shareLinks,
        }
      : {}),
    nextCursor: last ? base64url.encode(JSON.stringify([id, revision, last.path])) : undefined,
    entryPath: path,
    revisionMeta,
    level: audienceLevel(row),
    internalAccess,
    groups,
    grantSnapshot: delegated ? null : row.grantSnapshot,
    activeShareLinks: row.activeShareLinks,
    canTransfer: !!row.canTransfer,
  }
}

export type RevisionSummary = { number: number; author: string; createdAt: number; message: string | null }
export async function listRevisions(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  slug: string,
  cursor?: string,
  expectedId?: string,
) {
  const artefact = await liveHead(db, actor, slug, 'reader', expectedId)
  const after = cursor === undefined ? null : decodeCursor(cursor, revisionCursor)
  if (after && after[0] !== artefact.id)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different artefact')
  const { results } = await db
    .prepare(`SELECT r.number, CASE WHEN ?4 THEN m.name ELSE r.created_by END AS author,
      r.created_at AS createdAt, r.message FROM revisions r JOIN members m ON m.id = r.created_by
      WHERE r.artefact_id = ?1 AND r.number > ?2 AND (?3 IS NULL OR r.number < ?3)
      ORDER BY r.number DESC LIMIT 21`)
    .bind(
      artefact.id,
      artefact.revision - config.revisionRetention,
      after?.[1] ?? null,
      Number(expectedId !== undefined),
    )
    .all<RevisionSummary>()
  const last = trimLookahead(results, 20)
  return {
    revisions: results,
    nextCursor: last ? base64url.encode(JSON.stringify([artefact.id, last.number])) : undefined,
  }
}
export async function readFile(
  { env: { DB: db, BLOBS: blobs }, config }: Runtime,
  actor: Actor,
  slug: string,
  path: string,
  revision?: number,
  offset = 0,
  limit = 40_000,
) {
  checkPath(path)
  const artefact = await liveHead(db, actor, slug, 'reader')
  const number = revision ?? artefact.revision
  if (number <= artefact.revision - config.revisionRetention)
    throw new ArtefactError('not_found', 'Revision not found')
  const file = await findFile(db, artefact.id, number, path)
  const result = await blobText(blobs, file)
  const { sha256: _hash, ...metadata } = file
  return result.text === undefined
    ? { ...metadata, revision: number, reason: result.reason }
    : { ...metadata, revision: number, offset, ...textSlice(result.text, offset, Math.min(limit, 100_000)) }
}
