import type { Runtime } from '../config'
import { actorFacts } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { visibleGroupSql } from './group-access'
import { AuthorityUnavailable, type OperationContext } from './operation'
import { type GroupQuery, maxDescribedGroups } from './provider-client'

type Choice = { tag: string; count: number }
type FacetRow =
  | { family: number; value: string; name: null; kind: null; total: number }
  | {
      family: null
      value: string
      // Delegated rows name a group reference only; the operation's group query labels it.
      name: string | null
      kind: string | null
      total: number
    }

export type CatalogueFacets = {
  families: { prefix: string; label: string; values: Choice[] }[]
  groups: { slug: string; name: string; kind: string | null; count: number }[]
}

// The two aggregations share a readable set, not a tag × grant join. A value counts an artefact once.
// Prefixes contain no glob operators; require at least one character after the prefix.
const choices = `WITH readable AS MATERIALIZED (
    SELECT a.id FROM artefacts a WHERE a.deleted_at IS NULL AND ${accessRankSql('a', '?1')} >= 1
  )
  SELECT f.key AS family, t.tag AS value, NULL AS name, NULL AS kind, count(*) AS total
    FROM readable r JOIN artefact_tags t ON t.artefact_id = r.id
    JOIN json_each(?2) f ON t.tag GLOB (f.value || '?*')
    GROUP BY f.key, t.tag
  UNION ALL
  SELECT NULL, g.slug, g.name, g.kind, count(*)
    FROM readable r JOIN artefact_grants ag ON ag.artefact_id = r.id
    JOIN groups g ON g.id = ag.group_id WHERE g.status = 'active' AND ${visibleGroupSql('g', '?1')}
    GROUP BY g.slug
  ORDER BY family, value`

// Without tag families, visit only grants of active, visible groups. Starting with
// the catalogue's readable set here would scan unrelated artefacts on every page.
const groupChoices = [
  `SELECT g.slug, g.name, g.kind, count(*) AS count
    FROM groups g CROSS JOIN artefact_grants ag ON ag.group_id = g.id
    CROSS JOIN artefacts a ON a.id = ag.artefact_id WHERE g.status = 'active' AND a.deleted_at IS NULL AND`,
  visibleGroupSql('g', '?1'),
  'AND',
  accessRankSql('a', '?1'),
  '>= 1 GROUP BY g.slug ORDER BY g.slug',
].join(' ')

// Delegated, the readable set takes the page's facts (?3). Like the group filter
// (`catalogueFilterSql`), an internal actor may choose any reference granted in the facts' instance;
// an external actor chooses none.
const delegatedChoices = `WITH readable AS MATERIALIZED (
    SELECT a.id FROM artefacts a WHERE a.deleted_at IS NULL AND ${accessRankSql('a', '?1', '?3')} >= 1
  )
  SELECT f.key AS family, t.tag AS value, NULL AS name, NULL AS kind, count(*) AS total
    FROM readable r JOIN artefact_tags t ON t.artefact_id = r.id
    JOIN json_each(?2) f ON t.tag GLOB (f.value || '?*')
    GROUP BY f.key, t.tag
  UNION ALL
  SELECT NULL, ag.delegated_group, NULL, NULL, count(*)
    FROM readable r JOIN artefact_grants ag ON ag.artefact_id = r.id
    WHERE ag.group_id IS NULL AND ag.delegated_instance = json_extract(?3, '$.instance')
      AND json_extract(?3, '$.affiliation') = 'internal'
    GROUP BY ag.delegated_group
  ORDER BY family, value`

// The operation's single group query, in request order. An answer that cannot be used refuses the
// operation as a whole.
async function describeGroups(query: GroupQuery | null, refs: string[]) {
  if (!query) throw new Error('A delegated operation has its group query')
  const description = await query.describe(refs)
  if (description.outcome === 'unavailable') throw new AuthorityUnavailable()
  if (description.outcome === 'refused') throw new ArtefactError('forbidden', 'This identity has no access')
  return description.groups
}

// Whether a delegated actor may filter by a group: like a choice, only a discoverable, active group
// selects anything, so a filter never tells which documents carry a hidden group's grant.
export async function selectableGroup(query: GroupQuery | null, ref: string) {
  if (!ref) throw new ArtefactError('invalid_input', 'Invalid group filter')
  const [group] = await describeGroups(query, [ref])
  return group.discoverable && group.active
}

// One description of the most used references and the selected one, made only when the page offers
// or selects a group. A hidden or inactive group is neither offered nor selectable.
async function describedChoices(
  query: GroupQuery | null,
  counted: { ref: string; count: number }[],
  selected: string | undefined,
) {
  if (!counted.length && selected === undefined) return { groups: [] }
  // The offered choices are the same ranked candidates whatever the selection, which keeps the last
  // place: the choices shown never tell whether a selected hidden reference is among the grants.
  const shown = counted
    .sort((a, b) => b.count - a.count || (a.ref < b.ref ? -1 : 1))
    .slice(0, maxDescribedGroups - 1)
  const refs = shown.map(({ ref }) => ref)
  let at = selected === undefined ? -1 : refs.indexOf(selected)
  if (selected !== undefined && at < 0) at = refs.push(selected) - 1
  const described = await describeGroups(query, refs)
  const groups = shown
    .flatMap(({ ref, count }, index) => {
      const group = described[index]
      return group.discoverable && group.active
        ? [{ slug: ref, name: group.label, kind: group.kind, count }]
        : []
    })
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
  return at < 0 ? { groups } : { groups, selectable: described[at].discoverable && described[at].active }
}

// Delegated, `selected` is the page's group filter: the same description says whether it selects.
export async function catalogueFacets(
  { config, env: { DB: db } }: Runtime,
  { actor, groups: query }: OperationContext,
  selected?: string,
): Promise<CatalogueFacets & { selectable?: boolean }> {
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
  const prefixes = JSON.stringify(definitions.map(({ prefix }) => prefix))
  const { results } = await (facts === undefined
    ? db.prepare(choices).bind(actor.id, prefixes)
    : db.prepare(delegatedChoices).bind(actor.id, prefixes, facts)
  ).all<FacetRow>()
  const groups: CatalogueFacets['groups'] = []
  const counted: { ref: string; count: number }[] = []
  for (const row of results) {
    if (row.family !== null) families[row.family].values.push({ tag: row.value, count: row.total })
    else if (row.name === null) counted.push({ ref: row.value, count: row.total })
    else groups.push({ slug: row.value, name: row.name, kind: row.kind, count: row.total })
  }
  if (facts === undefined) return { families, groups }
  return { families, ...(await describedChoices(query, counted, selected)) }
}
