import type { Config } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'

// Visibility and internal access, shared by the local and the delegated access forms. With
// `changesOnly`, the current value submits as empty: nothing to change.
export function AudienceFields({
  config,
  artefact,
  t,
  changesOnly,
}: {
  config: Config
  artefact: ArtefactDetails
  t: AdminTranslate
  changesOnly?: true
}) {
  const copy = artefactLabels(config)
  const submitted = (value: string, current: string) => (changesOnly && value === current ? '' : value)
  return (
    <>
      <label>
        {t('visibility')}{' '}
        <select name="visibility" aria-describedby="forge-visibility-help">
          <option
            value={submitted('private', artefact.visibility)}
            selected={artefact.visibility === 'private'}
          >
            {t('private')}
          </option>
          <option
            value={submitted('public', artefact.visibility)}
            selected={artefact.visibility === 'public'}
          >
            {t('public')}
          </option>
        </select>
      </label>
      <label>
        {copy.internalAccess}{' '}
        <select name="internalAccess">
          {internalAccessValues.map((level) => (
            <option
              value={submitted(level, artefact.internalAccess)}
              selected={artefact.internalAccess === level}
            >
              {copy.levels[level]}
            </option>
          ))}
        </select>
      </label>
      <p id="forge-visibility-help">{copy.visibilityHelp}</p>
    </>
  )
}
