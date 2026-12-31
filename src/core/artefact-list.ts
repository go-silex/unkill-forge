import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import { type Actor, actorFacts } from './actor-projection'
import { accessLevel, accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { decodeCursor, normaliseTags, type Visibility } from './artefact-head'
import { artefactOwner, artefactOwnerColumns, type OwnerColumns } from './artefact-queries'
import { catalogueState, listedSql } from './catalogue-consistency'
import { catalogueFilter, catalogueFilterSql } from './catalogue-filter'
import { catalogueSearch, scanCataloguePage } from './catalogue-search'

// Position, query and filter key; delegated cursors add the issuing page's facts digest.
const listCursor = z.tuple([
  z.int().nonnegative(),
  z.uuid(),
  z.string(),
  z.string().optional(),
  z.string().optional(),
])
const accessChanged = 'Catalogue access changed; restart the search'
type Position = [number, string]
type Row = OwnerColumns & {
  id: string
  slug: string
  title: string
  displayTitle: string
  visibility: Visibility
  revision: number
  updatedAt: number
  tagList: string | null
  rank: number
}

type ListFilters = { query?: string; cursor?: string; tag?: string; tags?: string[]; group?: string }

export async function listArtefacts(
  { env: { DB: db } }: Runtime,
  member: Actor,
  { query = '', cursor, tag, tags = [], group }: ListFilters,
  // Delegated: the operation's group query found the selected group hidden or inactive.
  hiddenGroup = false,
) {
  requireMember(member)
  const selected = tag === undefined ? tags : [tag, ...tags]
  // A delegated actor's facts take ?6 and move the tags one place.
  const facts = actorFacts(member)
  const filter = catalogueFilter(
    selected.length ? normaliseTags(selected) : selected,
    group,
    facts !== undefined,
  )
  const after = cursor === undefined ? undefined : decodeCursor(cursor, listCursor)
  if (after && (after[2] !== query || (after[3] || undefined) !== filter.key))
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different query')
  const search = catalogueSearch(query)
  const factsSql = facts === undefined ? undefined : '?6'
  // Delegated, the digest of this call's facts: a continuation issued under other facts restarts.
  const reader = search.query || facts !== undefined ? await catalogueState(db, member) : undefined
  if (after && facts !== undefined && after[4] !== reader)
    throw new ArtefactError('invalid_input', accessChanged)
  if (hiddenGroup) return { artefacts: [], nextCursor: undefined }
  const sql = [
    'SELECT a.id, a.slug, a.title, a.catalogue_title AS displayTitle, a.visibility,',
    'a.current_revision AS revision, a.updated_at AS updatedAt,',
    artefactOwnerColumns,
    ',',
    "(SELECT group_concat(tag, ',' ORDER BY tag) FROM artefact_tags WHERE artefact_id = a.id) AS tagList,",
    accessRankSql('a', '?4', factsSql),
    'AS rank',
    'FROM artefacts a JOIN members owner ON owner.id = a.owner_id WHERE',
    listedSql,
    'AND a.updated_at <= ?1 AND (a.updated_at < ?1 OR a.id > ?2) AND rank > 0',
    'AND',
    catalogueFilterSql('?4', '?3', facts === undefined ? 6 : 7, filter.tags.length, facts !== undefined),
    'ORDER BY a.updated_at DESC, a.id LIMIT ?5',
  ].join(' ')
  const statement = db.prepare(sql)
  const page = await scanCataloguePage(
    search,
    after ? ([after[0], after[1]] as Position) : undefined,
    async (position: Position | undefined, limit: number) => {
      const { results } = await statement
        .bind(
          position?.[0] ?? Number.MAX_SAFE_INTEGER,
          position?.[1] ?? '',
          filter.group,
          member.id,
          limit,
          ...(facts === undefined ? [] : [facts]),
          ...filter.tags,
        )
        .all<Row>()
      return results
    },
    (row: Row): Position => [row.updatedAt, row.id],
    (
      {
        id: _id,
        displayTitle: _displayTitle,
        ownerId,
        ownerName,
        ownerActive,
        tagList: _tagList,
        rank,
        ...row
      }: Row,
      tags: string[],
    ) => ({
      ...row,
      owner: artefactOwner({ ownerId, ownerName, ownerActive }, facts !== undefined),
      access: accessLevel(rank),
      tags,
    }),
  )
  // Standalone reads the authority again; delegated facts do not change within the call.
  if (facts === undefined && reader !== undefined && reader !== (await catalogueState(db, member)))
    throw new ArtefactError('invalid_input', accessChanged)
  const position = page.next ? [...page.next, query] : undefined
  return {
    artefacts: page.artefacts,
    nextCursor: position
      ? base64url.encode(
          JSON.stringify(
            facts === undefined
              ? [...position, ...(filter.key ? [filter.key] : [])]
              : [...position, filter.key ?? '', reader],
          ),
        )
      : undefined,
  }
}
