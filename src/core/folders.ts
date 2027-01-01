import type { Config, Runtime } from '../config'
import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql, activeInternalSql, requireMember } from './artefact-access'
import { catalogueListSql } from './catalogue-consistency'
import type { PreviewHead } from './page-previews'

// A folder is one value of the catalogue family marked `folders`; without a tag, it holds the documents
// that have no value of that family. It classifies documents and never decides access.
export type Folder = {
  tag: string | null
  name: string | null
  count: number
  // Absent from an empty folder.
  latest: PreviewHead | null
  // The folders of the archived documents open on these alone.
  archived: boolean
}

export const folderFamily = (families: Config['catalogueFacets']) => families.find(({ folders }) => folders)

// One row per folder that holds a readable document. With a single max(), SQLite takes the other
// columns from the row that has it: the latest document. Only an internal member also gets the named
// folders without one: a name says that a client exists. A delegated actor's facts take ?3.
const foldersSql = (archived: boolean, facts?: string) =>
  [
    `WITH readable AS (
    SELECT t.tag, count(*) AS count, max(a.updated_at), a.id, a.slug, a.current_revision AS revision
    FROM artefacts a LEFT JOIN artefact_tags t ON t.artefact_id = a.id AND t.tag GLOB (?2 || '?*') WHERE`,
    catalogueListSql(archived),
    'AND',
    accessRankSql('a', '?1', facts),
    `>= 1 GROUP BY t.tag)
    SELECT r.tag, f.name, r.count, r.id, r.slug, r.revision
    FROM readable r LEFT JOIN catalogue_folders f ON f.tag = r.tag
    UNION ALL
    SELECT f.tag, f.name, 0, NULL, NULL, NULL FROM catalogue_folders f
    WHERE f.tag GLOB (?2 || '?*') AND NOT EXISTS (SELECT 1 FROM readable r WHERE r.tag = f.tag) AND`,
    activeInternalSql('?1', facts),
  ].join(' ')

type FolderRow = { tag: string | null; name: string | null; count: number } & (
  | PreviewHead
  | { id: null; slug: null; revision: null }
)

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
    .all<FolderRow>()
  const { compare } = new Intl.Collator(config.locale, { numeric: true })
  return results
    .map(({ tag, name, count, id, slug, revision }) => ({
      tag,
      // Without a known name, the value of the tag: nothing is guessed.
      name: name ?? (tag && tag.slice(family.prefix.length)),
      count,
      latest: id === null ? null : { id, slug, revision },
      archived,
    }))
    .sort((a, b) =>
      a.name === null || b.name === null
        ? Number(a.name === null) - Number(b.name === null)
        : compare(a.name, b.name),
    )
}

// The names of these folder tags, for a page that shows a document's own. Like the tags, they come from
// documents the person can read: the caller passes no other.
export async function folderNames({ config, env: { DB: db } }: Runtime, tags: readonly string[]) {
  const family = folderFamily(config.catalogueFacets)
  const filed = family ? tags.filter((tag) => tag.startsWith(family.prefix)) : []
  if (!filed.length) return new Map<string, string>()
  const { results } = await db
    .prepare('SELECT tag, name FROM catalogue_folders WHERE tag IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(filed))
    .all<{ tag: string; name: string }>()
  return new Map(results.map(({ tag, name }) => [tag, name]))
}
