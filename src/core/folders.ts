import type { Config, Runtime } from '../config'
import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { catalogueListSql } from './catalogue-consistency'
import type { PreviewHead } from './page-previews'

// A folder is one value of the catalogue family marked `folders`; without a tag, it holds the documents
// that have no value of that family. It classifies documents and never decides access.
export type Folder = {
  tag: string | null
  name: string | null
  count: number
  latest: PreviewHead
  // The folders of the archived documents open on these alone.
  archived: boolean
}

export const folderFamily = (families: Config['catalogueFacets']) => families.find(({ folders }) => folders)

// One row per folder that holds a readable document. With a single max(), SQLite takes the other
// columns from the row that has it: the latest document. A delegated actor's facts take ?3.
const foldersSql = (archived: boolean, facts?: string) =>
  [
    `SELECT t.tag, count(*) AS count, max(a.updated_at), a.id, a.slug, a.current_revision AS revision
    FROM artefacts a LEFT JOIN artefact_tags t ON t.artefact_id = a.id AND t.tag GLOB (?2 || '?*') WHERE`,
    catalogueListSql(archived),
    'AND',
    accessRankSql('a', '?1', facts),
    '>= 1 GROUP BY t.tag ORDER BY t.tag IS NULL, t.tag',
  ].join(' ')

export async function readableFolders(
  { config, env: { DB: db } }: Runtime,
  actor: Actor,
  archived = false,
): Promise<Folder[]> {
  const family = folderFamily(config.catalogueFacets)
  if (!family) return []
  requireMember(actor)
  const facts = actorFacts(actor)
  const { results } = await db
    .prepare(foldersSql(archived, facts === undefined ? undefined : '?3'))
    .bind(actor.id, family.prefix, ...(facts === undefined ? [] : [facts]))
    .all<PreviewHead & { tag: string | null; count: number }>()
  return results.map(({ tag, count, id, slug, revision }) => ({
    tag,
    name: tag && tag.slice(family.prefix.length),
    count,
    latest: { id, slug, revision },
    archived,
  }))
}
