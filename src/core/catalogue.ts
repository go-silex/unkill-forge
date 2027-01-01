import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { unpackArtefactTags } from './artefact-tags'
import {
  type AudienceFilter,
  type AudienceLevel,
  type AudienceLevelRow,
  audienceLevel,
  audienceLevelColumns,
} from './audience-level'
import { catalogueEligibleSql, catalogueListSql, catalogueState, listedSql } from './catalogue-consistency'
import { encodeCatalogueCursor, readCatalogueContinuation } from './catalogue-cursor'
import { catalogueFilterSql, checked, manageFilters } from './catalogue-filter'
import { catalogueCountLimit, catalogueSearch, scanCataloguePage } from './catalogue-search'
import { hashSecret } from './index'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

const favourite =
  'EXISTS (SELECT 1 FROM artefact_favourites f WHERE f.member_id = ?1 AND f.artefact_id = a.id)'
// `facts` is the delegated actor's facts parameter; standalone SQL has none.
const columns = (facts?: string) =>
  [
    'id, slug, catalogue_title AS displayTitle,',
    audienceLevelColumns(facts),
    `, (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,
  current_revision AS revision, updated_at AS updatedAt`,
  ].join(' ')
// Seek the member's saved IDs first for sparse favourites, then the documents they own in order.
// Otherwise merge the two ordered visibility seeks. Every path applies access and filters before LIMIT.
// A delegated actor's facts take ?9 and move the tags one place.
const orderedCandidates = (
  sort: 'recent' | 'title',
  tagCount: number,
  favourites: boolean,
  mine: boolean,
  archived: boolean,
  delegated: boolean,
  without: boolean,
  client: boolean,
) => {
  const title = sort === 'title'
  const facts = delegated ? '?9' : undefined
  const candidate = [
    'SELECT',
    columns(facts),
    `, ${favourites ? '1' : favourite} AS favourite`,
    title ? ', a.display_title_key AS titleKey' : '',
    favourites
      ? 'FROM artefact_favourites f CROSS JOIN artefacts a ON a.id = f.artefact_id WHERE f.member_id = ?1 AND'
      : mine
        ? `FROM artefacts a INDEXED BY artefacts_owner_${title ? 'title' : 'recent'} WHERE`
        : `FROM artefacts a INDEXED BY artefacts_catalogue_${title ? 'title_seek' : 'recent'} WHERE`,
    mine ? 'a.owner_id = ?1 AND' : '',
    catalogueEligibleSql(archived, facts),
    'AND',
    catalogueFilterSql('?1', '?5', delegated ? 10 : 9, tagCount, delegated, without, client),
    title ? 'AND (a.display_title_key, a.id) > (?3, ?4)' : 'AND (updated_at, id) < (?3, ?4)',
  ].join(' ')
  const order = title ? 'ORDER BY titleKey, id LIMIT ?6' : 'ORDER BY updatedAt DESC, id DESC LIMIT ?6'
  return favourites || mine
    ? `${candidate} AND visibility IN (?2, ?8) ${order}`
    : `${candidate} AND visibility = ?2 UNION ALL ${candidate} AND visibility = ?8 ${order}`
}
export type CatalogueSort = 'recent' | 'title'
export type CatalogueCounts = Record<AudienceFilter | 'all', number>
type Row = AudienceLevelRow & {
  id: string
  slug: string
  displayTitle: string
  tagList: string | null
  favourite: number
  revision: number
  updatedAt: number
}
export type CatalogueEntry = Pick<Row, 'id' | 'slug' | 'revision' | 'updatedAt'> & {
  title: string
  level: AudienceLevel
  favourite: boolean
  tags: string[]
}

export async function catalogueCounts({ env: { DB: db } }: Runtime, actor: Actor, archived = false) {
  requireMember(actor)
  const facts = actorFacts(actor)
  const factsSql = facts === undefined ? undefined : '?3'
  // One extra readable row detects overflow; never display partial counts.
  const { results } = await db
    .prepare(
      [
        'SELECT scope, client, shared, COUNT(*) AS total FROM ( SELECT',
        audienceLevelColumns(factsSql),
        `FROM artefacts a INDEXED BY artefacts_catalogue_recent WHERE`,
        catalogueListSql(archived),
        'AND',
        accessRankSql('a', '?1', factsSql),
        `>= 1 LIMIT ?2
      ) GROUP BY scope, client, shared`,
      ].join(' '),
    )
    .bind(actor.id, catalogueCountLimit + 1, ...(facts === undefined ? [] : [facts]))
    .all<AudienceLevelRow & { total: number }>()
  const counts: CatalogueCounts = {
    all: 0,
    private: 0,
    team: 0,
    internal: 0,
    client: 0,
    shared: 0,
    public: 0,
  }
  for (const row of results) {
    if (row.scope) counts[row.scope] += row.total
    if (row.client) counts.client += row.total
    if (row.shared) counts.shared += row.total
    counts.all += row.total
  }
  return counts.all <= catalogueCountLimit ? counts : null
}

export async function publicArtefacts({ env: { DB: db }, config }: Runtime, ctx?: ExecutionContext) {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.slug, a.title, a.updated_at AS updatedAt, r.number AS revision, r.entry_path AS path,
      (SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList
      FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = a.current_revision
      WHERE a.visibility = 'public' AND `.concat(listedSql, ' ORDER BY a.created_at DESC, a.slug LIMIT 200'),
    )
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
  member: Actor,
  params: URLSearchParams,
  access?: AudienceFilter,
  cursor?: string,
  // Delegated: the operation's group query found the selected group hidden or inactive.
  hiddenGroup = false,
  // Only what the people of this client group read too: the group of `clientRankSql`.
  client?: string,
) {
  requireMember(member)
  const search = catalogueSearch(params.get('q') ?? '')
  const { tag, facets, group, folder, filter } = manageFilters(
    params,
    config.catalogueFacets,
    isDelegated(member),
  )
  const favourites = checked(params, 'favourites')
  const mine = checked(params, 'mine')
  // A menu, whose first choice is empty.
  const archived = params.get('archived') !== '' && checked(params, 'archived')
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
    archived,
  } as const
  const after = await readCatalogueContinuation(config, cursor, settings)
  const result = {
    query: search.query,
    sort,
    tag,
    facets,
    group,
    folder,
    favourites,
    mine,
    archived,
    continued: after !== undefined,
  } as const
  if (filter.tags.length > 10 || hiddenGroup)
    return { ...result, artefacts: [], changed: false, nextCursor: undefined }
  const restart = () => ({ ...result, artefacts: [], changed: true, nextCursor: undefined })
  // A delegated page has one set of facts: its digest is computed from them, never re-read.
  const facts = actorFacts(member)
  // A preview is also served for one client: another one starts its own list. Hashed, because the length of a
  // cursor would tell that of the group's reference.
  const state = async () => {
    const current = await catalogueState(db, member)
    return client === undefined ? current : hashSecret(`${current}:${client}`)
  }
  const reader = await state()
  if (after && after.reader !== reader) return restart()

  const [scope, otherScope] =
    access === 'public'
      ? ['public']
      : access === undefined || access === 'shared'
        ? ['private', 'public']
        : ['private']
  const statement = db.prepare(
    orderedCandidates(
      sort,
      filter.tags.length,
      favourites,
      mine,
      archived,
      facts !== undefined,
      !!filter.without,
      client !== undefined,
    ),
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
          client ?? filter.group,
          limit,
          selected,
          otherScope ?? null,
          ...(facts === undefined ? [] : [facts]),
          ...filter.tags,
          ...(filter.without ? [filter.without] : []),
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
      level: audienceLevel(row),
      favourite: row.favourite === 1,
      revision: row.revision,
      updatedAt: row.updatedAt,
    }),
  )
  // Every seek checks access. Discard the page if the reader's authority changed between seeks.
  if (facts === undefined && reader !== (await state())) return restart()
  const nextCursor = next ? await encodeCatalogueCursor(config, settings, next) : undefined
  return { ...result, artefacts, changed: false, nextCursor }
}
