import type { Config } from '../../config'
import { artefactAccessValues } from '../../core/artefact-access'
import type { OfferedAudience } from '../../core/delegated-audience-view'
import { messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { grantField, grantValue } from './delegated-access-form'
import { delegatedAccessLabels } from './delegated-access-labels'
import { groupKindLabel } from './group-labels'
import { Badge } from './page'

type Group = NonNullable<OfferedAudience['offered']>

export function GroupName({ config, group }: { config: Config; group: Group }) {
  return (
    <span>
      <strong dir="auto">{group.label}</strong> · {groupKindLabel(config, group.kind)} ·{' '}
      <code>{group.reference}</code>
      {/* Each affiliation is opened under a rule of its own. */}
      {` · ${messages(config).affiliations[group.affiliation]}`}
    </span>
  )
}

function levels(group: Group) {
  return group.affiliation === 'external' ? (['reader'] as const) : artefactAccessValues
}

// One choice per visible or offered group, and one for all the hidden grants together.
export function GroupChoices({ config, audience }: { config: Config; audience: OfferedAudience }) {
  const copy = artefactLabels(config)
  const labels = delegatedAccessLabels(config)
  const { groups, offered, hidden } = audience
  const hiddenCount = hidden.active + hidden.inactive
  return (
    <>
      {groups.map((group) => (
        <label>
          <GroupName config={config} group={group} />
          <select name={grantField}>
            {(group.active ? levels(group) : [group.access]).map((level) => (
              <option value={grantValue(group.reference, level)} selected={level === group.access}>
                {copy.levels[level]}
              </option>
            ))}
            <option value={grantValue(group.reference, 'remove')}>{labels.remove}</option>
          </select>
          {!group.active && <span>{labels.archivedChoice}</span>}
        </label>
      ))}
      {offered && (
        <label>
          <span>
            <Badge variant="ok">{labels.newGroup}</Badge> <GroupName config={config} group={offered} />
          </span>
          {/* No level is preselected: opening an address with a choice never prepares a grant. */}
          <select name={grantField} required>
            <option value="">{labels.chooseAccess}</option>
            {levels(offered).map((level) => (
              <option value={grantValue(offered.reference, level)}>{copy.levels[level]}</option>
            ))}
            <option value={grantValue(offered.reference, 'remove')}>{labels.doNotAdd}</option>
          </select>
        </label>
      )}
      {hiddenCount > 0 && (
        <>
          <label>
            <input
              type="checkbox"
              name="removeHidden"
              value="all"
              aria-describedby="forge-hidden-grants-help"
            />
            {labels.removeHidden(hiddenCount)}
          </label>
          <p id="forge-hidden-grants-help" class="forge-audience-help">
            {labels.hiddenHelp}
          </p>
        </>
      )}
    </>
  )
}
