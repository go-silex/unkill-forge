import type { Config } from '../../config'
import { artefactAccessValues } from '../../core/artefact-access'
import type { ArtefactDetails } from '../../core/artefacts'
import type { OfferedAudience } from '../../core/delegated-audience'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { AudienceFields } from './artefact-settings'
import { choicesValue, grantField, grantValue } from './delegated-access-form'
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
type Group = OfferedAudience['offered'][number]

function GroupName({ config, group }: { config: Config; group: Group }) {
  return (
    <span>
      <strong dir="auto">{group.label}</strong> · {groupKindLabel(config, group.kind)} ·{' '}
      <code>{group.reference}</code>
    </span>
  )
}

function levels(group: Group) {
  return group.affiliation === 'external' ? (['reader'] as const) : artefactAccessValues
}

// The access form over the application's groups (ADR-0002 §3). It names only groups the actor may see;
// the others appear as one count, kept unless the collective removal is checked.
export function DelegatedAccess({ config, artefact, audience, path, t }: AccessProps) {
  const copy = artefactLabels(config)
  const labels = delegatedAccessLabels(config)
  const { groups, offered, hidden, choiceLost } = audience
  const hiddenCount = hidden.active + hidden.inactive
  const summary = hiddenCount > 0 && <p>{labels.hidden(hiddenCount, hidden.active, hidden.inactive)}</p>
  const search = new URLSearchParams({ artefact: artefact.slug })
  if (offered.length) search.set('add', choicesValue(offered.map(({ reference }) => reference)))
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
        open={offered.length > 0 || choiceLost}
      >
        <summary>{messages(config).detail.manageAudience}</summary>
        <p>
          <a href={`/groups?${search}`}>{labels.find}</a>
        </p>
        <p class="forge-audience-help">{labels.findHelp}</p>
        <Action
          action="access"
          label={messages(config).detail.save}
          variant="primary"
          path={path}
          fields={{
            artefactId: artefact.id,
            presentation: audience.presentation,
            shownVisibility: audience.visibility,
            shownInternalAccess: audience.internalAccess,
            grantRows: groups.length + offered.length,
          }}
        >
          <AudienceFields config={config} artefact={artefact} t={t} />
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
          {offered.map((group) => (
            <label>
              <span>
                <Badge variant="ok">{labels.newGroup}</Badge> <GroupName config={config} group={group} />
              </span>
              {/* No level is preselected: opening an address with a choice never prepares a grant. */}
              <select name={grantField} required>
                <option value="">{labels.chooseAccess}</option>
                {levels(group).map((level) => (
                  <option value={grantValue(group.reference, level)}>{copy.levels[level]}</option>
                ))}
                <option value={grantValue(group.reference, 'remove')}>{labels.doNotAdd}</option>
              </select>
            </label>
          ))}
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
        </Action>
      </details>
    </>
  )
}
