import type { Config } from '../../config'
import { type GroupStatus, groupKindPattern } from '../../core/group-metadata'
import type { Affiliation } from '../../core/index'
import { messages } from '../../i18n'
import { groupKindLabel, groupLabels } from './group-labels'

const uncategorized = '-'

type GroupFilters = { kind?: string | null; affiliation?: Affiliation; status: GroupStatus }

export function groupFilters(query: URLSearchParams): GroupFilters | null {
  const kind = query.get('kind') || undefined
  const affiliation = query.get('affiliation') || undefined
  const status = query.get('status') || 'active'
  if (kind && kind !== uncategorized && !groupKindPattern.test(kind)) return null
  if (affiliation !== undefined && affiliation !== 'internal' && affiliation !== 'external') return null
  if (status !== 'active' && status !== 'archived') return null
  return { kind: kind === uncategorized ? null : kind, affiliation, status }
}

export function groupFilterQuery({ kind, affiliation, status }: GroupFilters): URLSearchParams {
  const query = new URLSearchParams()
  if (kind !== undefined) query.set('kind', kind ?? uncategorized)
  if (affiliation) query.set('affiliation', affiliation)
  if (status !== 'active') query.set('status', status)
  return query
}

export function GroupFiltersForm({
  config,
  path,
  filters,
  kinds,
}: {
  config: Config
  path: string
  filters: GroupFilters
  kinds: (string | null)[]
}) {
  const t = messages(config)
  const copy = groupLabels(config)
  const choices = new Set<string | null>([...config.groupKinds.map(({ id }) => id), ...kinds])
  if (filters.kind !== undefined) choices.add(filters.kind)
  return (
    <form method="get" action={path} class="forge-toolbar forge-form" aria-label={copy.filters}>
      <label>
        {copy.kind}
        <select name="kind">
          <option value="" selected={filters.kind === undefined}>
            {copy.allKinds}
          </option>
          {[...choices].map((kind) => (
            <option value={kind ?? uncategorized} selected={kind === filters.kind}>
              {groupKindLabel(config, kind)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t.membership.affiliation}
        <select name="affiliation">
          <option value="" selected={!filters.affiliation}>
            {copy.allAffiliations}
          </option>
          {(['internal', 'external'] as const).map((value) => (
            <option value={value} selected={value === filters.affiliation}>
              {t.affiliations[value]}
            </option>
          ))}
        </select>
      </label>
      <label>
        {copy.status}
        <select name="status">
          {(['active', 'archived'] as const).map((value) => (
            <option value={value} selected={value === filters.status}>
              {copy[value]}
            </option>
          ))}
        </select>
      </label>
      <button type="submit">{copy.apply}</button>
    </form>
  )
}
