import type { Config } from '../../config'
import { type InternalAccess, internalAccessValues } from '../../core/artefact-access'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { contextRankLabels } from './context-rank-labels'

// Where every document must keep an internal level, `none` is not a choice. A document restricted before
// that submits an empty value instead: nothing to change, so another edit never opens it.
function InternalLevelField({ config, level }: { config: Config; level: InternalAccess }) {
  const copy = artefactLabels(config)
  const required = config.requireInternalAccess
  return (
    <label>
      {copy.internalAccess}{' '}
      <select name="internalAccess">
        {required && level === 'none' && (
          <option value="" selected>
            {copy.keepRestricted}
          </option>
        )}
        {internalAccessValues.map(
          (value) =>
            !(required && value === 'none') && (
              <option value={value} selected={level === value}>
                {copy.levels[value]}
              </option>
            ),
        )}
      </select>
    </label>
  )
}

// Visibility and internal access, shared by the local and the delegated access forms. With `changesOnly`, the
// current visibility submits as empty: nothing to change. A delegated document has no internal access of
// its own, so it asks for visibility alone.
export function AudienceFields({
  config,
  artefact,
  t,
  changesOnly,
  publicClosed,
}: {
  config: Config
  artefact: Pick<ArtefactDetails, 'visibility' | 'internalAccess'>
  t: AdminTranslate
  changesOnly?: true
  // Why the core refuses to make the document public, when it does. One already public stays available.
  publicClosed?: string
}) {
  const copy = artefactLabels(config)
  const submitted = (value: string, current: string) => (changesOnly && value === current ? '' : value)
  const level = artefact.internalAccess
  return (
    <>
      <label>
        {t('visibility')}{' '}
        <select name="visibility" aria-describedby="forge-visibility-help">
          <option
            value={submitted('private', artefact.visibility)}
            selected={artefact.visibility === 'private'}
          >
            {t(config.requireInternalAccess ? 'notPublic' : 'private')}
          </option>
          <option
            value={submitted('public', artefact.visibility)}
            selected={artefact.visibility === 'public'}
            disabled={publicClosed !== undefined && artefact.visibility !== 'public'}
          >
            {t('public')}
          </option>
        </select>
      </label>
      {level !== undefined && <InternalLevelField config={config} level={level} />}
      <p id="forge-visibility-help">
        {level === undefined ? contextRankLabels(config).visibilityHelp : copy.visibilityHelp}
        {publicClosed && ` ${publicClosed}`}
      </p>
    </>
  )
}
