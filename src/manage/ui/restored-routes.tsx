import type { Config } from '../../config'
import type { RestoredAccess } from '../../core/document-sharing'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { contextualAccessLabels } from './contextual-access-labels'
import { inheritedLabels } from './inherited-labels'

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
  const inherited = inheritedLabels(config)
  const { levels } = artefactLabels(config)
  const { visibility, internalAccess, activeLinks, shortLinks, hasGroups, refusal, groupsMayRefuse } = access
  // Without a stored level (contract version 3), a restore always brings the inherited ranks back.
  const internal =
    internalAccess === undefined
      ? inherited.restored
      : internalAccess !== 'none' && `${labels.internalAccess} (${levels[internalAccess]})`
  const routes = [
    visibility === 'public' && t('public'),
    internal,
    hasGroups && labels.restoredGroups,
    activeLinks > 0 && `${labels.links} (${activeLinks})`,
    shortLinks > 0 && `${labels.shortLinks} (${shortLinks})`,
  ].filter((route) => route !== false)
  return (
    <small class="forge-admin-meta">
      {routes.length
        ? `${labels.restores}${config.locale === 'fr' ? ' ' : ''}: ${routes.join(', ')}.`
        : labels.restoresNothing}
      {refusal &&
        ` ${
          refusal === 'unbound_context'
            ? labels.restoreUnbound
            : internalAccess === undefined
              ? inherited.restorePower
              : labels.restorePower
        }`}
      {groupsMayRefuse && ` ${labels.restoreGroups}`}
    </small>
  )
}
