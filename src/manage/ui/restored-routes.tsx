import type { Config } from '../../config'
import type { RestoredAccess } from '../../core/document-sharing'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { contextualAccessLabels } from './contextual-access-labels'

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
  const labels = contextualAccessLabels(config)
  const { levels } = artefactLabels(config)
  const { visibility, internalAccess, activeLinks, shortLinks, hasGroups, refusal, groupsMayRefuse } = access
  const routes = [
    visibility === 'public' && t('public'),
    internalAccess !== 'none' && `${labels.internalAccess} (${levels[internalAccess]})`,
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
