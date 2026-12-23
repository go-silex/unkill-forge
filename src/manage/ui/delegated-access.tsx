import type { Config } from '../../config'
import { artefactAccessValues } from '../../core/artefact-access'
import type { ArtefactDetails } from '../../core/artefacts'
import type { OfferedAudience } from '../../core/delegated-audience-view'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { AudienceFields } from './audience-fields'
import { grantField, grantValue } from './delegated-access-form'
import { delegatedAccessLabels } from './delegated-access-labels'
import { groupKindLabel } from './group-labels'
import { Action, Badge } from './page'

type AccessProps = {
  config: Config
  artefact: ArtefactDetails
  audience: OfferedAudience
  path: string
  t: AdminTranslate
}
type Group = NonNullable<OfferedAudience['offered']>

export function GroupName({ config, group }: { config: Config; group: Group }) {
  return (
    <span>
      <strong dir="auto">{group.label}</strong> · {groupKindLabel(config, group.kind)} ·{' '}
      <code>{group.reference}</code>
      {/* Under contract version 2, each affiliation is opened under a rule of its own. */}
      {config.contractVersion === '2' && ` · ${messages(config).affiliations[group.affiliation]}`}
    </span>
  )
}

function levels(group: Group) {
  return group.affiliation === 'external' ? (['reader'] as const) : artefactAccessValues
}

// One choice per visible or offered group, and one for all the hidden grants together.
export function GroupChoices({ config, audience }: Pick<AccessProps, 'config' | 'audience'>) {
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

// The access form over the application's groups (ADR-0002 §3). It names only groups the actor may see;
// the others appear as one count, kept unless the collective removal is checked.
export function DelegatedAccess({ config, artefact, audience, path, t }: AccessProps) {
  const copy = artefactLabels(config)
  const labels = delegatedAccessLabels(config)
  const { groups, offered, hidden, choiceLost } = audience
  const hiddenCount = hidden.active + hidden.inactive
  const summary = hiddenCount > 0 && <p>{labels.hidden(hiddenCount, hidden.active, hidden.inactive)}</p>
  return (
    <>
      <p>{groups.length || hiddenCount ? copy.groupGrants : copy.noGroupGrants}</p>
      {groups.length > 0 && (
        <ul class="forge-group-grants">
          {groups.map((group) => (
            <li>
              <GroupName config={config} group={group} /> · {copy.levels[group.access]}{' '}
              {!group.active && <Badge variant="warn">{copy.archivedGrant}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {summary}
      {choiceLost && <p role="alert">{labels.choiceLost}</p>}
      <details
        class="forge-detail__disclosure forge-detail__access"
        id="access"
        open={offered !== undefined || choiceLost}
      >
        <summary>{messages(config).detail.manageAudience}</summary>
        <p>
          <a href={`/groups?artefact=${artefact.slug}`}>{labels.find}</a>
        </p>
        <p class="forge-audience-help">{labels.findHelp}</p>
        <Action
          action="access"
          label={messages(config).detail.save}
          variant="primary"
          path={path}
          fields={{ artefactId: artefact.id, presentation: audience.presentation }}
        >
          <AudienceFields config={config} artefact={artefact} t={t} changesOnly />
          <GroupChoices config={config} audience={audience} />
        </Action>
      </details>
    </>
  )
}
