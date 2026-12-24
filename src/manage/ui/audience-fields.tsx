import type { Config } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AdminTranslate } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { inheritedLabels } from './inherited-labels'

// Visibility and internal access, shared by the local and the delegated access forms. With
// `changesOnly`, the current value submits as empty: nothing to change. An artefact without a stored
// internal access (contract version 3) asks for visibility alone.
export function AudienceFields({
  config,
  artefact,
  t,
  changesOnly,
  closed = {},
}: {
  config: Config
  artefact: Pick<ArtefactDetails, 'visibility' | 'internalAccess'>
  t: AdminTranslate
  changesOnly?: true
  // Why the core refuses to open one of these further, when it does. What is already open stays available.
  closed?: { public?: string; internal?: string }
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
            {t('private')}
          </option>
          <option
            value={submitted('public', artefact.visibility)}
            selected={artefact.visibility === 'public'}
            disabled={closed.public !== undefined && artefact.visibility !== 'public'}
          >
            {t('public')}
          </option>
        </select>
      </label>
      {level !== undefined && (
        <>
          <label>
            {copy.internalAccess}{' '}
            <select name="internalAccess" aria-describedby={closed.internal && 'forge-internal-closed'}>
              {internalAccessValues.map((value, rank) => (
                <option
                  value={submitted(value, level)}
                  selected={level === value}
                  disabled={closed.internal !== undefined && rank > internalAccessValues.indexOf(level)}
                >
                  {copy.levels[value]}
                </option>
              ))}
            </select>
          </label>
          {closed.internal && <p id="forge-internal-closed">{closed.internal}</p>}
        </>
      )}
      <p id="forge-visibility-help">
        {level === undefined ? inheritedLabels(config).visibilityHelp : copy.visibilityHelp}
        {closed.public && ` ${closed.public}`}
      </p>
    </>
  )
}
