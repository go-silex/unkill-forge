import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, type InternalAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import { unpackArtefactTags } from './artefact-tags'
import { catalogueEligibleSql, catalogueState, hasActiveShareLinksSql } from './catalogue-consistency'
import { encodeCatalogueCursor, readCatalogueContinuation } from './catalogue-cursor'
import { catalogueFilterSql, manageFilters } from './catalogue-filter'
import { catalogueCountLimit, catalogueSearch, scanCataloguePage } from './catalogue-search'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

const shared = hasActiveShareLinksSql('a')
// `facts` is the delegated actor's facts parameter; standalone SQL has none.
const groupsColumn = (facts?: string) =>
  "CASE a.visibility WHEN 'private' THEN ".concat(hasGroupGrantsSql('a', facts), ' ELSE 0 END AS hasGroups')
const favourite =
  'EXISTS (SELECT 1 FROM artefact_favourites f WHERE f.member_id = ?1 AND f.artefact_id = a.id)'
const columns = (facts?: string) =>
  [
    'id, slug, catalogue_title AS displayTitle, visibility, internal_access AS internalAccess,',
    groupsColumn(facts),
    ',',
    shared,
    `AS shared,
  (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,
  current_revision AS revision, updated_at AS updatedAt`,
  ].join(' ')
// Seek the documents a member owns, or their saved IDs for sparse favourites; otherwise merge the two
// ordered visibility seeks. Access and filters apply before LIMIT, except to owned documents: LIMIT counts
// every one examined and `kept` tells which to list, so a rare filter cannot read all that a person owns.
// A delegated actor's facts take ?9 and move the tags one place.
const orderedCandidates = (
  sort: 'recent' | 'title',
  tagCount: number,
  favourites: boolean,
  mine: boolean,
  delegated: boolean,
) => {
  const title = sort === 'title'
  const facts = delegated ? '?9' : undefined
  const selected = [
    catalogueEligibleSql(facts),
    'AND',
    catalogueFilterSql('?1', '?5', delegated ? 10 : 9, tagCount, facts),
  ].join(' ')
  const select = ['SELECT', columns(facts), title ? ', a.display_title_key AS titleKey' : ''].join(' ')
  const position = title ? '(a.display_title_key, a.id) > (?3, ?4)' : '(updated_at, id) < (?3, ?4)'
  const order = title ? 'ORDER BY titleKey, id LIMIT ?6' : 'ORDER BY updatedAt DESC, id DESC LIMIT ?6'
  if (mine)
    return `${select}, ${favourite} AS favourite,
      (visibility IN (?2, ?8) AND ${selected}${favourites ? ` AND ${favourite}` : ''}) IS TRUE AS kept
      FROM artefacts a INDEXED BY artefacts_owner_${title ? 'title' : 'recent'}
      WHERE a.owner_id = ?1 AND a.deleted_at IS NULL AND ${position} ${order}`
  const candidate = [
    select,
    `, ${favourites ? '1' : favourite} AS favourite`,
    favourites
      ? 'FROM artefact_favourites f CROSS JOIN artefacts a ON a.id = f.artefact_id WHERE f.member_id = ?1 AND'
      : `FROM artefacts a INDEXED BY artefacts_catalogue_${title ? 'title_seek' : 'recent'} WHERE`,
    selected,
    'AND',
    position,
  ].join(' ')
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
  // My documents only. 0: examined, and left out by access or a filter.
  kept?: number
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

export async function catalogueCounts({ env: { DB: db } }: Runtime, actor: Actor) {
  requireMember(actor)
  const facts = actorFacts(actor)
  const factsSql = facts === undefined ? undefined : '?3'
  // One extra readable row detects overflow; never display partial counts.
  const { results } = await db
    .prepare(
      [
        `SELECT visibility, internalAccess, hasGroups, shared, COUNT(*) AS total FROM (
        SELECT visibility, internal_access AS internalAccess,`,
        groupsColumn(factsSql),
        ',',
        shared,
        `AS shared
        FROM artefacts a INDEXED BY artefacts_catalogue_recent
        WHERE deleted_at IS NULL AND`,
        accessRankSql('a', '?1', factsSql),
        `>= 1 LIMIT ?2
      ) GROUP BY visibility, internalAccess, hasGroups, shared`,
      ].join(' '),
    )
    .bind(actor.id, catalogueCountLimit + 1, ...(facts === undefined ? [] : [facts]))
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

function checked(params: URLSearchParams, name: 'favourites' | 'mine') {
  const values = params.getAll(name)
  if (values.length > 1 || (values.length === 1 && values[0] !== '1'))
    throw new ArtefactError('invalid_input', `Invalid ${name} filter`)
  return values.length === 1
}

export async function searchArtefacts(
  { env: { DB: db }, config }: Runtime,
  member: Actor,
  params: URLSearchParams,
  access?: CatalogueAccess,
  cursor?: string,
  // Delegated: the operation's group query found the selected group hidden or inactive.
  hiddenGroup = false,
) {
  requireMember(member)
  const search = catalogueSearch(params.get('q') ?? '')
  const { tag, facets, group, filter } = manageFilters(params, config.catalogueFacets, isDelegated(member))
  const favourites = checked(params, 'favourites')
  const mine = checked(params, 'mine')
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
    mine,
  } as const
  const after = await readCatalogueContinuation(config, cursor, settings)
  const result = {
    query: search.query,
    sort,
    tag,
    facets,
    group,
    favourites,
    mine,
    continued: after !== undefined,
  } as const
  if (filter.tags.length > 10 || hiddenGroup)
    return { ...result, artefacts: [], changed: false, nextCursor: undefined }
  const restart = () => ({ ...result, artefacts: [], changed: true, nextCursor: undefined })
  // A delegated page has one set of facts: its digest is computed from them, never re-read.
  const facts = actorFacts(member)
  const reader = await catalogueState(db, member)
  if (after && after.reader !== reader) return restart()

  const [scope, otherScope] =
    access === 'public'
      ? ['public']
      : access === 'private' || access === 'internal' || access === 'groups'
        ? ['private']
        : ['private', 'public']
  const statement = db.prepare(
    orderedCandidates(sort, filter.tags.length, favourites, mine, facts !== undefined),
  )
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
          ...(facts === undefined ? [] : [facts]),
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
  if (facts === undefined && reader !== (await catalogueState(db, member))) return restart()
  const nextCursor = next ? await encodeCatalogueCursor(config, settings, next) : undefined
  return { ...result, artefacts, changed: false, nextCursor }
}
