import type { Config } from '../../config'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { contextRankLabels } from './context-rank-labels'

// Where every document stays open to internal members, none is private: it is public or it is not.
export const visibilityLabel = (config: Config, visibility: ArtefactDetails['visibility']) =>
  visibility === 'private' && config.requireInternalAccess ? 'notPublic' : visibility

// Whether anyone can read the document, for the local and the delegated access forms. With `changesOnly`, the
// current choice submits as empty: nothing to change.
export function VisibilityField({
  config,
  current,
  t,
  changesOnly,
  publicClosed,
}: {
  config: Config
  current: ArtefactDetails['visibility']
  t: AdminTranslate
  changesOnly?: true
  // Why the core refuses to make the document public, when it does. One already public stays available.
  publicClosed?: string
}) {
  const submitted = (value: string) => (changesOnly && value === current ? '' : value)
  const help =
    config.authority.mode === 'delegated'
      ? contextRankLabels(config).visibilityHelp
      : artefactLabels(config).visibilityHelp
  return (
    <>
      <label>
        {t('visibility')}{' '}
        <select name="visibility" aria-describedby="forge-visibility-help">
          <option value={submitted('private')} selected={current === 'private'}>
            {t(visibilityLabel(config, 'private'))}
          </option>
          <option
            value={submitted('public')}
            selected={current === 'public'}
            disabled={publicClosed !== undefined && current !== 'public'}
          >
            {t('public')}
          </option>
        </select>
      </label>
      <p id="forge-visibility-help" class="forge-audience-help">
        {help}
        {publicClosed && ` ${publicClosed}`}
      </p>
    </>
  )
}
