import type { Runtime } from '../config'
import { accessRankSql, type InternalAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import { unpackArtefactTags } from './artefact-tags'
import { catalogueEligibleSql, catalogueState, hasActiveShareLinksSql } from './catalogue-consistency'
import { encodeCatalogueCursor, readCatalogueContinuation } from './catalogue-cursor'
import { catalogueFilterSql, manageFilters } from './catalogue-filter'
import { catalogueCountLimit, catalogueSearch, scanCataloguePage } from './catalogue-search'
import type { Member } from './index'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

const shared = hasActiveShareLinksSql('a')
const hasGroups = hasGroupGrantsSql('a')
const groupsColumn = `CASE a.visibility WHEN 'private' THEN ${hasGroups} ELSE 0 END AS hasGroups`
const favourite =
  'EXISTS (SELECT 1 FROM artefact_favourites f WHERE f.member_id = ?1 AND f.artefact_id = a.id)'
const columns = [
  `id, slug, catalogue_title AS displayTitle, visibility, internal_access AS internalAccess, ${groupsColumn},`,
  shared,
  `AS shared,
  (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,
  current_revision AS revision, updated_at AS updatedAt`,
].join(' ')
const readable = `${accessRankSql('a', '?1')} >= 1`
// Seek the member's saved IDs first for sparse favourites. Otherwise merge the two
// ordered visibility seeks. Both paths apply access and filters before LIMIT.
const orderedCandidates = (sort: 'recent' | 'title', tagCount: number, favourites: boolean) => {
  const title = sort === 'title'
  const candidate = [
    'SELECT',
    columns,
    `, ${favourites ? '1' : favourite} AS favourite`,
    title ? ', a.display_title_key AS titleKey' : '',
    favourites
      ? 'FROM artefact_favourites f CROSS JOIN artefacts a ON a.id = f.artefact_id WHERE f.member_id = ?1 AND'
      : `FROM artefacts a INDEXED BY artefacts_catalogue_${title ? 'title_seek' : 'recent'} WHERE`,
    catalogueEligibleSql,
    'AND',
    catalogueFilterSql('?1', '?5', 9, tagCount),
    title ? 'AND (a.display_title_key, a.id) > (?3, ?4)' : 'AND (updated_at, id) < (?3, ?4)',
  ].join(' ')
  const order = title ? 'ORDER BY titleKey, id LIMIT ?6' : 'ORDER BY updatedAt DESC, id DESC LIMIT ?6'
  return favourites
    ? `${candidate} AND visibility IN (?2, ?8) ${order}`
    : `${candidate} AND visibility = ?2 UNION ALL ${candidate} AND visibility = ?8 ${order}`
}
export type CatalogueAccess = AudiencePreset | 'shared'
export type CatalogueSort = 'recent' | 'title'
export type CatalogueCounts = Record<CatalogueAccess | 'all', number>
type Row = {
  id: string
  slug: string
  displayTitle: string
  tagList: string | null
  visibility: 'private' | 'public'
  internalAccess: InternalAccess
  hasGroups: number
  shared: number
  favourite: number
  revision: number
  updatedAt: number
}
export type CatalogueEntry = Pick<Row, 'id' | 'slug' | 'revision' | 'updatedAt'> & {
  title: string
  visibility: AudiencePreset
  shared: boolean
  favourite: boolean
  tags: string[]
}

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
  const search = catalogueSearch(params.get('q') ?? '')
  const { tag, facets, group, filter } = manageFilters(params, config.catalogueFacets)
  const favouriteParams = params.getAll('favourites')
  if (favouriteParams.length > 1 || (favouriteParams.length === 1 && favouriteParams[0] !== '1'))
    throw new ArtefactError('invalid_input', 'Invalid favourites filter')
  const favourites = favouriteParams.length === 1
  const sort = params.get('sort') || 'recent'
  if (sort !== 'recent' && sort !== 'title')
    throw new ArtefactError('invalid_input', 'Invalid catalogue sort')
  const selected = access ?? null
  const settings = {
    member: member.id,
    query: search.query,
    access: selected,
    sort,
    filter: filter.key,
    favourites,
  } as const
  const after = await readCatalogueContinuation(config, cursor, settings)
  const result = {
    query: search.query,
    sort,
    tag,
    facets,
    group,
    favourites,
    continued: after !== undefined,
  } as const
  if (filter.tags.length > 10) return { ...result, artefacts: [], changed: false, nextCursor: undefined }
  const restart = () => ({ ...result, artefacts: [], changed: true, nextCursor: undefined })
  const reader = await catalogueState(db, member.id)
  if (after && after.reader !== reader) return restart()

  const [scope, otherScope] =
    access === 'public'
      ? ['public']
      : access === 'private' || access === 'internal' || access === 'groups'
        ? ['private']
        : ['private', 'public']
  const statement = db.prepare(orderedCandidates(sort, filter.tags.length, favourites))
  const { artefacts, next } = await scanCataloguePage(
    search,
    after,
    async (position, limit) => {
      const { results } = await statement
        .bind(
          member.id,
          scope,
          position?.order ?? (sort === 'title' ? '' : Number.MAX_SAFE_INTEGER),
          position?.id ?? '',
          filter.group,
          limit,
          selected,
          otherScope ?? null,
          ...filter.tags,
        )
        .all<Row & { titleKey?: string }>()
      return results
    },
    (row) => ({ reader, order: row.titleKey ?? row.updatedAt, id: row.id }),
    (row, tags): CatalogueEntry => ({
      id: row.id,
      slug: row.slug,
      title: row.displayTitle,
      tags,
      visibility: audiencePreset(row),
      shared: row.shared === 1,
      favourite: row.favourite === 1,
      revision: row.revision,
      updatedAt: row.updatedAt,
    }),
  )
  // Every seek checks access. Discard the page if the reader's authority changed between seeks.
  if (reader !== (await catalogueState(db, member.id))) return restart()
  const nextCursor = next ? await encodeCatalogueCursor(config, settings, next) : undefined
  return { ...result, artefacts, changed: false, nextCursor }
}
