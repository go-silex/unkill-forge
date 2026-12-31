import type { Runtime } from '../config'
import { actorFacts, isContextual, isDelegated } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { listedSql } from './catalogue-consistency'
import { visibleGroupSql } from './group-access'
import { describeGroups } from './group-query'
import type { OperationContext } from './operation'

type Choice = { tag: string; count: number }
type FacetRow =
  | { family: number; value: string; name: null; kind: null; total: number }
  | { family: null; value: string; name: string; kind: string | null; total: number }

export type CatalogueFacets = {
  families: { prefix: string; label: string; values: Choice[] }[]
  // Standalone, every visible group granted on a readable artefact, with its count. Delegated, only
  // the selected group, while the application shows it as active: Manage finds the others by search.
  groups: { slug: string; name: string; kind: string | null; count?: number }[]
}

// The two aggregations share a readable set, not a tag × grant join. A value counts an artefact once.
// Prefixes contain no glob operators; require at least one character after the prefix.
// A delegated actor's facts take ?3.
const familyChoices = (facts?: string) =>
  'WITH readable AS MATERIALIZED (SELECT a.id FROM artefacts a WHERE '.concat(
    listedSql,
    ' AND ',
    accessRankSql('a', '?1', facts),
    ` >= 1
  )
  SELECT f.key AS family, t.tag AS value, NULL AS name, NULL AS kind, count(*) AS total
    FROM readable r JOIN artefact_tags t ON t.artefact_id = r.id
    JOIN json_each(?2) f ON t.tag GLOB (f.value || '?*')
    GROUP BY f.key, t.tag`,
  )
const choices = `${familyChoices()}
  UNION ALL
  SELECT NULL, g.slug, g.name, g.kind, count(*)
    FROM readable r JOIN artefact_grants ag ON ag.artefact_id = r.id
    JOIN groups g ON g.id = ag.group_id WHERE g.status = 'active' AND ${visibleGroupSql('g', '?1')}
    GROUP BY g.slug
  ORDER BY family, value`
const delegatedChoices = `${familyChoices('?3')}
  ORDER BY family, value`

// Without tag families, visit only grants of active, visible groups. Starting with
// the catalogue's readable set here would scan unrelated artefacts on every page.
const groupChoices = [
  `SELECT g.slug, g.name, g.kind, count(*) AS count
    FROM groups g CROSS JOIN artefact_grants ag ON ag.group_id = g.id
    CROSS JOIN artefacts a ON a.id = ag.artefact_id WHERE g.status = 'active' AND`,
  listedSql,
  'AND',
  visibleGroupSql('g', '?1'),
  'AND',
  accessRankSql('a', '?1'),
  '>= 1 GROUP BY g.slug ORDER BY g.slug',
].join(' ')

// The group a delegated actor filters by. Only a discoverable, active group selects anything or is
// named, so a filter never tells which documents carry a hidden group's grant. Under a contextual contract a
// catalogue page asks the directory nothing (contextual-authority-v2 §9), so no group is known to be
// discoverable and none selects.
async function selectedGroup({ actor, groups: query }: OperationContext, ref: string) {
  if (!ref) throw new ArtefactError('invalid_input', 'Invalid group filter')
  if (isContextual(actor)) return undefined
  const [group] = await describeGroups(query, [ref])
  return group.discoverable && group.active ? group : undefined
}

export async function selectableGroup(context: OperationContext, ref: string) {
  return (await selectedGroup(context, ref)) !== undefined
}

// `selected` is a delegated page's group filter. The operation's one description names it and says
// whether it selects: `groups` is empty when it does not. Only internal actors filter by a group
// (`catalogueFilterSql`), so an external one's selection is neither described nor named.
export async function catalogueFacets(
  { config, env: { DB: db } }: Runtime,
  context: OperationContext,
  selected?: string,
): Promise<CatalogueFacets> {
  const { actor } = context
  requireMember(actor)
  const { catalogueFacets: definitions, locale } = config
  const facts = actorFacts(actor)
  if (!definitions.length && facts === undefined) {
    const { results: groups } = await db
      .prepare(groupChoices)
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
      ? db.prepare(choices).bind(actor.id, prefixes)
      : db.prepare(delegatedChoices).bind(actor.id, prefixes, facts)
    ).all<FacetRow>()
    for (const row of results) {
      if (row.family !== null) families[row.family].values.push({ tag: row.value, count: row.total })
      else groups.push({ slug: row.value, name: row.name, kind: row.kind, count: row.total })
    }
  }
  if (isDelegated(actor) && actor.delegated.affiliation === 'internal' && selected !== undefined) {
    const group = await selectedGroup(context, selected)
    if (group) groups.push({ slug: selected, name: group.label, kind: group.kind })
  }
  return { families, groups }
}
