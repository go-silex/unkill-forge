import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { catalogueListSql } from './catalogue-consistency'
import { visibleGroupSql } from './group-access'

type Choice = { tag: string; count: number }
type FacetRow =
  | { family: number; value: string; name: null; kind: null; total: number }
  | { family: null; value: string; name: string; kind: string | null; total: number }

// The menus. In the catalogue, the family marked `folders` has none: `folders.ts` lists it as places to open.
export type CatalogueFacets = {
  families: { prefix: string; label: string; values: Choice[] }[]
  // Standalone, every visible group granted on a readable artefact, with its count. Delegated, only
  // the selected group, while the application shows it as active: Manage finds the others by search.
  groups: { slug: string; name: string; kind: string | null; count?: number }[]
}

// The two aggregations share a readable set, not a tag × grant join. A value counts an artefact once.
// Prefixes contain no glob operators; require at least one character after the prefix.
// A delegated actor's facts take ?3.
const familyChoices = (listed: string, facts?: string) =>
  'WITH readable AS MATERIALIZED (SELECT a.id FROM artefacts a WHERE '.concat(
    listed,
    ' AND ',
    accessRankSql('a', '?1', facts),
    ` >= 1
  )
  SELECT f.key AS family, t.tag AS value, NULL AS name, NULL AS kind, count(*) AS total
    FROM readable r JOIN artefact_tags t ON t.artefact_id = r.id
    JOIN json_each(?2) f ON t.tag GLOB (f.value || '?*')
    GROUP BY f.key, t.tag`,
  )
const choices = (listed: string) => `${familyChoices(listed)}
  UNION ALL
  SELECT NULL, g.slug, g.name, g.kind, count(*)
    FROM readable r JOIN artefact_grants ag ON ag.artefact_id = r.id
    JOIN groups g ON g.id = ag.group_id WHERE g.status = 'active' AND ${visibleGroupSql('g', '?1')}
    GROUP BY g.slug
  ORDER BY family, value`
const familiesOnly = (listed: string, facts?: string) => `${familyChoices(listed, facts)}
  ORDER BY family, value`

// Without tag families, visit only grants of active, visible groups. Starting with
// the catalogue's readable set here would scan unrelated artefacts on every page.
const groupChoices = (listed: string) =>
  [
    `SELECT g.slug, g.name, g.kind, count(*) AS count
    FROM groups g CROSS JOIN artefact_grants ag ON ag.group_id = g.id
    CROSS JOIN artefacts a ON a.id = ag.artefact_id WHERE g.status = 'active' AND`,
    listed,
    'AND',
    visibleGroupSql('g', '?1'),
    'AND',
    accessRankSql('a', '?1'),
    '>= 1 GROUP BY g.slug ORDER BY g.slug',
  ].join(' ')

// Whether a page's group filter selects nothing. A delegated catalogue page asks the directory nothing,
// so no group is known to be discoverable: naming one never tells which
// documents carry a hidden group's grant.
export function hidesGroup(actor: Actor, ref: string | undefined): boolean {
  if (!isDelegated(actor) || ref === undefined) return false
  if (!ref) throw new ArtefactError('invalid_input', 'Invalid group filter')
  return true
}

export async function catalogueFacets(
  { config, env: { DB: db } }: Runtime,
  actor: Actor,
  // The menus of the active or archived list. `familiesAlone` is for the fields of a document: every family and
  // value in use, archived documents included, and no group.
  { archived = false, familiesAlone = false }: { archived?: boolean; familiesAlone?: boolean } = {},
): Promise<CatalogueFacets> {
  requireMember(actor)
  const { locale } = config
  const definitions = config.catalogueFacets.filter(({ folders }) => familiesAlone || !folders)
  const listed = familiesAlone ? 'a.deleted_at IS NULL' : catalogueListSql(archived)
  const facts = actorFacts(actor)
  if (!definitions.length && facts === undefined && !familiesAlone) {
    const { results: groups } = await db
      .prepare(groupChoices(listed))
      .bind(actor.id)
      .all<CatalogueFacets['groups'][number]>()
    return { families: [], groups }
  }
  const families: CatalogueFacets['families'] = definitions.map(({ prefix, label }) => ({
    prefix,
    label: label[locale],
    values: [],
  }))
  const groups: CatalogueFacets['groups'] = []
  if (definitions.length) {
    const prefixes = JSON.stringify(definitions.map(({ prefix }) => prefix))
    const { results } = await (facts === undefined
      ? db.prepare((familiesAlone ? familiesOnly : choices)(listed)).bind(actor.id, prefixes)
      : db.prepare(familiesOnly(listed, '?3')).bind(actor.id, prefixes, facts)
    ).all<FacetRow>()
    for (const row of results) {
      if (row.family !== null) families[row.family].values.push({ tag: row.value, count: row.total })
      else groups.push({ slug: row.value, name: row.name, kind: row.kind, count: row.total })
    }
  }
  return { families, groups }
}
