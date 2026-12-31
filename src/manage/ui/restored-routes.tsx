import type { Config } from '../../config'
import type { RestoredAccess } from '../../core/document-sharing'
import type { AdminTranslate } from '../../i18n'
import { contextRankLabels } from './context-rank-labels'
import { delegatedAccessLabels } from './delegated-access-labels'

// What restoring a deleted document brings back, before the administrator restores it.
export function RestoredRoutes({
  config,
  t,
  access,
}: {
  config: Config
  t: AdminTranslate
  access: RestoredAccess
}) {
  const labels = delegatedAccessLabels(config)
  const { visibility, inheritsAccess, activeLinks, shortLinks, hasGroups, refusal, groupsMayRefuse } = access
  const routes = [
    visibility === 'public' && t('public'),
    inheritsAccess && contextRankLabels(config).restored,
    hasGroups && labels.restoredGroups,
    activeLinks > 0 && `${labels.links} (${activeLinks})`,
    shortLinks > 0 && `${labels.shortLinks} (${shortLinks})`,
  ].filter((route) => route !== false)
  return (
    <small class="forge-admin-meta">
      {routes.length
        ? `${labels.restores}${config.locale === 'fr' ? ' ' : ''}: ${routes.join(', ')}.`
        : labels.restoresNothing}
      {refusal && ` ${refusal === 'unbound_context' ? labels.restoreUnbound : labels.restorePower}`}
      {groupsMayRefuse && ` ${labels.restoreGroups}`}
    </small>
  )
}
