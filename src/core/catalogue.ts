import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import { accessRankSql, type InternalAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import { isArtefactTag, unpackArtefactTags } from './artefact-tags'
import { gallerySearch } from './gallery-search'
import type { Member } from './index'
import { adminPageSize, trimLookahead } from './pagination'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

const cursorAccess = z.enum(['private', 'internal', 'groups', 'shared', 'public']).nullable()
const cursorTag = z.string().optional()
const recentCursor = z.tuple([z.string(), cursorAccess, z.literal('recent'), z.int(), z.string(), cursorTag])
const searchCursor = z.tuple([z.string(), cursorAccess, z.literal('slug-scan'), z.string(), cursorTag])
const prefixCursor = z.tuple([z.string(), cursorAccess, z.enum(['slug', 'title']), z.string(), z.string()])
const cursorSchema = z.union([recentCursor, searchCursor, prefixCursor])
const searchBatchSize = 100
// Pin the active-link index so a share probe never walks an artefact's revocation history.
export function hasActiveShareLinksSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM share_links INDEXED BY share_links_active_artefact
    WHERE artefact_id = ${alias}.id AND revoked_at IS NULL)`
}
const shared = hasActiveShareLinksSql('a')
const hasGroups = hasGroupGrantsSql('a')
const groupsColumn = `CASE a.visibility WHEN 'private' THEN ${hasGroups} ELSE 0 END AS hasGroups`
const columns = [
  `id, slug, title, visibility, internal_access AS internalAccess, ${groupsColumn},`,
  shared,
  `AS shared,
  (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,
  current_revision AS revision, updated_at AS updatedAt`,
].join(' ')
const readable = `${accessRankSql('a', '?1')} >= 1`
const eligible = [
  'deleted_at IS NULL AND',
  readable,
  `AND (?5 IS NULL OR EXISTS (SELECT 1 FROM artefact_tags WHERE artefact_id = a.id AND tag = ?5))
  AND CASE ?7 WHEN 'private' THEN a.internal_access = 'none' AND NOT ${hasGroups}
    WHEN 'internal' THEN a.internal_access <> 'none' AND NOT ${hasGroups}
    WHEN 'groups' THEN ${hasGroups} WHEN 'shared' THEN`,
  shared,
  'ELSE 1 END',
].join(' ')
// Merge ordered slug index seeks before LIMIT; publishing does not move the seek key.
const candidate = [
  'SELECT',
  columns,
  `, hex(lower(slug)) || '!' || id AS term
  FROM artefacts a INDEXED BY artefacts_catalogue_slug WHERE`,
  eligible,
  'AND term > ?3',
].join(' ')
const searchCandidates = [
  candidate,
  'AND visibility = ?2 UNION ALL',
  candidate,
  'AND visibility = ?4 ORDER BY term LIMIT ?6',
].join(' ')
export type CatalogueAccess = AudiencePreset | 'shared'
type Row = {
  id: string
  slug: string
  title: string
  tagList: string | null
  visibility: 'private' | 'public'
  internalAccess: InternalAccess
  hasGroups: number
  shared: number
  revision: number
  updatedAt: number
}
export type CatalogueEntry = Pick<Row, 'id' | 'slug' | 'title' | 'revision' | 'updatedAt'> & {
  visibility: AudiencePreset
  shared: boolean
  tags: string[]
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export const catalogueCountLimit = 1_000

export async function catalogueCounts({ env: { DB: db } }: Runtime, member: Member) {
  requireMember(member)
  // One extra readable row detects overflow; never display partial counts.
  const { results } = await db
    .prepare(
      [
        `SELECT visibility, internalAccess, hasGroups, shared, COUNT(*) AS total FROM (
        SELECT visibility, internal_access AS internalAccess, ${groupsColumn},`,
        shared,
        `AS shared
        FROM artefacts a INDEXED BY artefacts_catalogue_recent
        WHERE deleted_at IS NULL AND`,
        readable,
        `LIMIT ?2
      ) GROUP BY visibility, internalAccess, hasGroups, shared`,
      ].join(' '),
    )
    .bind(member.id, catalogueCountLimit + 1)
    .all<Pick<Row, 'visibility' | 'internalAccess' | 'hasGroups' | 'shared'> & { total: number }>()
  const counts = { all: 0, private: 0, internal: 0, groups: 0, shared: 0, public: 0 }
  for (const row of results) {
    counts[audiencePreset(row)] += row.total
    if (row.shared) counts.shared += row.total
    counts.all += row.total
  }
  return counts.all <= catalogueCountLimit ? counts : null
}

export async function publicArtefacts({ env: { DB: db }, config }: Runtime, ctx?: ExecutionContext) {
  const { results } = await db
    .prepare(`SELECT a.id, a.slug, a.title, a.updated_at AS updatedAt, r.number AS revision, r.entry_path AS path,
      (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList
      FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = a.current_revision
      WHERE a.deleted_at IS NULL AND a.visibility = 'public'
      ORDER BY a.created_at DESC, a.slug LIMIT 200`)
    .all<
      RevisionEntry & {
        id: string
        slug: string
        title: string
        updatedAt: number
        revision: number
        tagList: string | null
      }
    >()
  const legacy = results.filter(({ path }) => path === null)
  if (legacy.length > 0) {
    const entries = await db.batch<RevisionEntry>(
      legacy.map(({ id, revision }) => computeRevisionEntry(db, id, revision)),
    )
    for (const [index, row] of legacy.entries()) row.path = entries[index].results[0]?.path ?? null
    await cacheRevisionEntries(db, legacy, ctx)
  }
  const artefacts = []
  for (const { slug, title, path, updatedAt, tagList } of results) {
    if (path === null) continue
    artefacts.push({
      slug,
      title,
      url: entryUrl(config.readOrigin, slug, path),
      updatedAt,
      tags: unpackArtefactTags(tagList),
    })
  }
  return artefacts
}

export async function searchArtefacts(
  { env: { DB: db } }: Runtime,
  member: Member,
  params: URLSearchParams,
  access?: CatalogueAccess,
  cursor?: string,
) {
  requireMember(member)
  const { query, matches } = gallerySearch(params)
  const tag = params.get('tag') || undefined
  if (tag !== undefined && !isArtefactTag(tag)) throw new ArtefactError('invalid_input', 'Invalid tag filter')
  const selected = access ?? null
  let after: z.infer<typeof recentCursor> | z.infer<typeof searchCursor> | undefined
  try {
    if (cursor !== undefined) {
      if (cursor.length > 4096) throw new Error()
      const decoded = cursorSchema.parse(JSON.parse(new TextDecoder().decode(base64url.decode(cursor))))
      // Old prefix and activity-order search cursors cannot resume this scan.
      if (decoded[2] === 'slug-scan' || (decoded[2] === 'recent' && !decoded[0])) {
        const cursorTag = decoded[2] === 'recent' ? decoded[5] : decoded[4]
        if (decoded[0] !== query || decoded[1] !== selected || cursorTag !== tag) throw new Error()
        after = decoded
      } else if (tag !== undefined) {
        throw new Error()
      }
    }
  } catch {
    throw new ArtefactError('invalid_input', 'Invalid catalogue query or cursor')
  }
  const scopes =
    access === 'public'
      ? ['public']
      : access === 'private' || access === 'internal' || access === 'groups'
        ? ['private']
        : ['private', 'public']
  const artefacts: CatalogueEntry[] = []
  const collect = (row: Row) => {
    const tags = unpackArtefactTags(row.tagList)
    if (!matches({ slug: row.slug, title: row.title, tags })) return
    artefacts.push({
      id: row.id,
      slug: row.slug,
      title: row.title,
      tags,
      visibility: audiencePreset(row),
      shared: row.shared === 1,
      revision: row.revision,
      updatedAt: row.updatedAt,
    })
  }
  let nextCursor: string | undefined
  if (query) {
    const statement = db.prepare(searchCandidates)
    let term = after?.[2] === 'slug-scan' ? after[3] : ''
    let remaining = catalogueCountLimit
    while (remaining > 0) {
      const size = Math.min(searchBatchSize, remaining)
      const { results } = await statement
        .bind(member.id, scopes[0], term, scopes[1] ?? null, tag ?? null, size + 1, selected)
        .all<Row & { term: string }>()
      const candidates = Math.min(size, results.length)
      let consumed = 0
      while (consumed < candidates && artefacts.length < adminPageSize) {
        const row = results[consumed++]
        term = row.term
        collect(row)
      }
      remaining -= consumed
      if (consumed === results.length) break
      if (artefacts.length === adminPageSize || remaining === 0) {
        // Resume after the last candidate actually checked, not the end of the fetched batch.
        nextCursor = base64url.encode(
          JSON.stringify([query, selected, 'slug-scan', term, ...(tag ? [tag] : [])]),
        )
        break
      }
    }
  } else {
    const statement = db.prepare(
      [
        'SELECT',
        columns,
        'FROM artefacts a INDEXED BY artefacts_catalogue_recent WHERE',
        eligible,
        'AND visibility = ?2 AND (updated_at, id) < (?3, ?4) ORDER BY updated_at DESC, id DESC LIMIT ?6',
      ].join(' '),
    )
    const pages = await db.batch<Row>(
      scopes.map((scope) =>
        statement.bind(
          member.id,
          scope,
          after?.[2] === 'recent' ? after[3] : Number.MAX_SAFE_INTEGER,
          after?.[2] === 'recent' ? after[4] : '',
          tag ?? null,
          adminPageSize + 1,
          selected,
        ),
      ),
    )
    const rows = pages
      .flatMap((page) => page.results)
      .sort((a, b) => b.updatedAt - a.updatedAt || compare(b.id, a.id))
      .slice(0, adminPageSize + 1)
    const last = trimLookahead(rows, adminPageSize)
    for (const row of rows) collect(row)
    if (last)
      nextCursor = base64url.encode(
        JSON.stringify([query, selected, 'recent', last.updatedAt, last.id, ...(tag ? [tag] : [])]),
      )
  }
  return {
    artefacts,
    query,
    tag: tag ?? '',
    continued: after !== undefined,
    nextCursor,
  }
}
