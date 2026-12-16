import type { Config } from '../../config'
import { messages } from '../../i18n'

const labels = {
  en: {
    filters: 'Group filters',
    kind: 'Kind',
    allKinds: 'All kinds',
    uncategorized: 'Uncategorized',
    allAffiliations: 'All affiliations',
    status: 'Status',
    active: 'Active',
    archived: 'Archived',
    apply: 'Apply filters',
  },
  fr: {
    filters: 'Filtres des groupes',
    kind: 'Catégorie',
    allKinds: 'Toutes les catégories',
    uncategorized: 'Sans catégorie',
    allAffiliations: 'Toutes les affiliations',
    status: 'État',
    active: 'Actif',
    archived: 'Archivé',
    apply: 'Appliquer les filtres',
  },
}

export function groupLabels(config: Config) {
  return labels[config.locale]
}

export function groupKindLabel(config: Config, kind: string | null): string {
  if (kind === null) return groupLabels(config).uncategorized
  return config.groupKinds.find(({ id }) => id === kind)?.label[config.locale] ?? kind
}

export function groupSourceLabel(config: Config, source: string | null): string {
  if (source === null) return messages(config).groups.manual
  return config.providers.find(({ id }) => id === source)?.label ?? source
}
