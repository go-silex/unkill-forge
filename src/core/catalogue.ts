import type { Runtime } from '../config'
import { accessRankSql, type InternalAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import { isArtefactTag, unpackArtefactTags } from './artefact-tags'
import { catalogueEligibleSql, catalogueState, hasActiveShareLinksSql } from './catalogue-consistency'
import { encodeCatalogueCursor, readCatalogueContinuation } from './catalogue-cursor'
import { gallerySearch } from './gallery-search'
import type { Member } from './index'
import { adminPageSize } from './pagination'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

const searchBatchSize = 100
const shared = hasActiveShareLinksSql('a')
const hasGroups = hasGroupGrantsSql('a')
const groupsColumn = `CASE a.visibility WHEN 'private' THEN ${hasGroups} ELSE 0 END AS hasGroups`
const columns = [
  `id, slug, title AS rawTitle, catalogue_title AS title, visibility, internal_access AS internalAccess, ${groupsColumn},`,
  shared,
  `AS shared,
  (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,
  current_revision AS revision, updated_at AS updatedAt`,
].join(' ')
const readable = `${accessRankSql('a', '?1')} >= 1`
const eligible = catalogueEligibleSql
// Merge both visibility index seeks before LIMIT, in the same order used for resumption.
const orderedCandidates = (sort: 'recent' | 'title') => {
  const title = sort === 'title'
  const candidate = [
    'SELECT',
    columns,
    title ? ", hex(lower(catalogue_title)) || '!' || id AS term" : '',
    `FROM artefacts a INDEXED BY artefacts_catalogue_${title ? 'display_title' : 'recent'} WHERE`,
    eligible,
    title ? 'AND term > ?3' : 'AND (updated_at, id) < (?3, ?4)',
  ].join(' ')
  return [
    candidate,
    'AND visibility = ?2 UNION ALL',
    candidate,
    'AND visibility = ?8',
    title ? 'ORDER BY term LIMIT ?6' : 'ORDER BY updatedAt DESC, id DESC LIMIT ?6',
  ].join(' ')
}
export type CatalogueAccess = AudiencePreset | 'shared'
export type CatalogueSort = 'recent' | 'title'
export type CatalogueCounts = Record<CatalogueAccess | 'all', number>
type Row = {
  id: string
  slug: string
  title: string
  rawTitle: string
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
  const counts: CatalogueCounts = { all: 0, private: 0, internal: 0, groups: 0, shared: 0, public: 0 }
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
  { env: { DB: db }, config }: Runtime,
  member: Member,
  params: URLSearchParams,
  access?: CatalogueAccess,
  cursor?: string,
) {
  requireMember(member)
  const { query, matches } = gallerySearch(params)
  const tag = params.get('tag') || undefined
  if (tag !== undefined && !isArtefactTag(tag)) throw new ArtefactError('invalid_input', 'Invalid tag filter')
  const sort = params.get('sort') || 'recent'
  if (sort !== 'recent' && sort !== 'title')
    throw new ArtefactError('invalid_input', 'Invalid catalogue sort')
  const selected = access ?? null
  const after = await readCatalogueContinuation(config, cursor, {
    member: member.id,
    query,
    access: selected,
    sort,
    tag,
  })
  const result = { query, sort: sort as CatalogueSort, tag: tag ?? '', continued: after !== undefined }
  const restart = () => ({ ...result, artefacts: [], changed: true, nextCursor: undefined })
  const reader = await catalogueState(db, member.id)
  if (after && after.reader !== reader) return restart()

  const [scope, otherScope] =
    access === 'public'
      ? ['public']
      : access === 'private' || access === 'internal' || access === 'groups'
        ? ['private']
        : ['private', 'public']
  const statement = db.prepare(orderedCandidates(sort))
  const artefacts: CatalogueEntry[] = []
  let term = after?.term ?? ''
  let updatedAt = after?.updatedAt ?? Number.MAX_SAFE_INTEGER
  let id = after?.id ?? ''
  let remaining = catalogueCountLimit
  let hasMore = false
  while (remaining > 0) {
    const size = Math.min(query ? searchBatchSize : adminPageSize, remaining)
    const { results } = await statement
      .bind(
        member.id,
        scope,
        sort === 'title' ? term : updatedAt,
        id,
        tag ?? null,
        size + 1,
        selected,
        otherScope ?? null,
      )
      .all<Row & { term: string }>()
    const candidates = Math.min(size, results.length)
    let consumed = 0
    while (consumed < candidates && artefacts.length < adminPageSize) {
      const row = results[consumed++]
      if (sort === 'title') term = row.term
      else {
        updatedAt = row.updatedAt
        id = row.id
      }
      const tags = unpackArtefactTags(row.tagList)
      if (!matches({ slug: row.slug, title: row.rawTitle, tags })) continue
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
    remaining -= consumed
    if (consumed === results.length) break
    if (artefacts.length === adminPageSize || remaining === 0) {
      hasMore = true
      break
    }
  }
  // Access is checked on every seek. Do not mix pages if the reader's authority
  // changed between the batched seeks, and never retry the scan in this request.
  if (reader !== (await catalogueState(db, member.id))) return restart()
  const nextCursor = hasMore
    ? await encodeCatalogueCursor(config, {
        member: member.id,
        query,
        access: selected,
        sort,
        tag,
        reader,
        term,
        updatedAt,
        id,
      })
    : undefined
  return { ...result, artefacts, changed: false, nextCursor }
}
