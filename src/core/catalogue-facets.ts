import type { Runtime } from '../config'
import { accessRankSql, requireMember } from './artefact-access'
import { visibleGroupSql } from './group-access'
import type { Member } from './index'

type Choice = { tag: string; count: number }
type FacetRow =
  | { family: number; value: string; name: null; kind: null; total: number }
  | {
      family: null
      value: string
      name: string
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

export async function catalogueFacets(
  { config, env: { DB: db } }: Runtime,
  member: Member,
): Promise<CatalogueFacets> {
  requireMember(member)
  const { catalogueFacets: definitions, locale } = config
  if (!definitions.length) {
    const { results: groups } = await db
      .prepare(groupChoices)
      .bind(member.id)
      .all<CatalogueFacets['groups'][number]>()
    return { families: [], groups }
  }
  const families: CatalogueFacets['families'] = definitions.map(({ prefix, label }) => ({
    prefix,
    label: label[locale],
    values: [],
  }))
  const groups: CatalogueFacets['groups'] = []
  const { results } = await db
    .prepare(choices)
    .bind(member.id, JSON.stringify(definitions.map(({ prefix }) => prefix)))
    .all<FacetRow>()
  for (const row of results) {
    if (row.family === null)
      groups.push({ slug: row.value, name: row.name, kind: row.kind, count: row.total })
    else families[row.family].values.push({ tag: row.value, count: row.total })
  }
  return { families, groups }
}
