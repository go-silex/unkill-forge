import type { Config } from '../../config'
import type { Visibility } from '../../core/artefact-head'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AudiencePreview } from '../../core/delegated-audience-preview'
import type { OfferedAudience } from '../../core/delegated-audience-view'
import type { DocumentSharing } from '../../core/document-sharing'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { VisibilityField } from './audience-fields'
import { contextRankLabels } from './context-rank-labels'
import { type DelegatedChange, grantField, grantValue } from './delegated-access-form'
import { delegatedAccessLabels } from './delegated-access-labels'
import type { DocumentPlace } from './document-place'
import { GroupChoices, GroupName } from './group-choices'
import { Action, Table } from './page'

// Access to a document in delegated mode, as the core described it for this operation. These views hide or
// disable what a write would refuse, and say why; every write decides again.

type Common = { config: Config; t: AdminTranslate; place: DocumentPlace }
// The ID keeps the search on this document if its slug names another one by then.
const findPath = (slug: string, id: string) =>
  `/groups?${new URLSearchParams({ artefact: slug, artefactId: id })}`

// Whether everyone inside keeps their usual rights, for a document that has a context.
function InsideField({ config, current, closed }: { config: Config; current: boolean; closed: boolean }) {
  const labels = delegatedAccessLabels(config)
  return (
    <>
      <label>
        {labels.inside}{' '}
        <select name="inheritsAccess" aria-describedby="forge-inside-help">
          <option value={current ? '' : 'on'} selected={current} disabled={closed && !current}>
            {labels.everyoneInside}
          </option>
          <option value={current ? 'off' : ''} selected={!current}>
            {labels.chosenInside}
          </option>
        </select>
      </label>
      <p id="forge-inside-help" class="forge-audience-help">
        {labels.insideHelp}
        {closed && !current && ` ${labels.insideClosed}`}
      </p>
    </>
  )
}

// Access inside, visibility and a new link; with an `audience`, the groups it shows too.
function AccessForm({
  config,
  t,
  place,
  artefact,
  sharing: { attachment, openings },
  audience,
}: Common & {
  artefact: Pick<ArtefactDetails, 'id' | 'visibility' | 'inheritsAccess'>
  sharing: DocumentSharing
  audience?: OfferedAudience
}) {
  const labels = delegatedAccessLabels(config)
  return (
    <Action
      action="review-access"
      label={labels.review}
      variant="primary"
      path={place.access}
      fields={{ artefactId: artefact.id, ...(audience && { presentation: audience.presentation }) }}
    >
      {attachment !== 'none' && (
        <InsideField config={config} current={!!artefact.inheritsAccess} closed={!openings.internal} />
      )}
      <VisibilityField
        config={config}
        current={artefact.visibility}
        t={t}
        changesOnly
        publicClosed={openings.anonymous ? undefined : labels.publicClosed}
      />
      {audience && <GroupChoices config={config} audience={audience} />}
      {openings.anonymous ? (
        <label>
          <input type="checkbox" name="shareLink" value="create" /> {labels.createLink}
        </label>
      ) : (
        <p>{labels.linkClosed}</p>
      )}
    </Action>
  )
}

// The card between access inside and outside, which one form changes together. The read behind the page
// names no group: seeing them is a step of its own.
export function DelegatedAccess({
  config,
  t,
  place,
  artefact,
  sharing,
}: Common & { artefact: ArtefactDetails; sharing: DocumentSharing }) {
  const labels = delegatedAccessLabels(config)
  return (
    <section class="forge-panel-card forge-detail__access" id="access">
      <h3>{messages(config).detail.manageAudience}</h3>
      <p>{artefact.audience?.hasGroups ? labels.hasGroups : labels.noGroups}</p>
      {sharing.attachment !== 'attached' && <p>{labels[sharing.attachment]}</p>}
      {sharing.attachment !== 'none' && (
        <>
          <p>{labels.groupsSeparate}</p>
          <div class="forge-detail__actions">
            {artefact.audience?.hasGroups && (
              <Action
                action="review-groups"
                label={labels.changeGroups}
                path={place.access}
                fields={{ artefactId: artefact.id }}
              />
            )}
            <a class="forge-button" href={findPath(artefact.slug, artefact.id)}>
              {labels.findGroup}
            </a>
          </div>
        </>
      )}
      <AccessForm {...{ config, t, place, artefact, sharing }} />
    </section>
  )
}

// The current audience, as this Manager may see it, for them to choose a change.
export function AccessEditor({
  slug,
  artefactId,
  audience,
  ...form
}: Common & { slug: string; artefactId: string; audience: OfferedAudience; sharing: DocumentSharing }) {
  const { config } = form
  const labels = delegatedAccessLabels(config)
  const { visibility, inheritsAccess, groups, offered, hidden, choiceLost, powerMissing } = audience
  const hiddenCount = hidden.active + hidden.inactive
  return (
    <div class="forge-choice__review">
      {choiceLost && <p role="alert">{powerMissing ? labels.powerMissing : labels.choiceLost}</p>}
      <section class="forge-panel-card forge-detail__access">
        <h3>{messages(config).detail.manageAudience}</h3>
        <p>{contextRankLabels(config).rule}</p>
        {!groups.length && !hiddenCount && !offered && <p>{labels.noGroups}</p>}
        {hiddenCount > 0 && <p>{labels.hiddenGrants(hiddenCount, hidden.active, hidden.inactive)}</p>}
        <AccessForm {...form} artefact={{ id: artefactId, visibility, inheritsAccess }} audience={audience} />
      </section>
      <div class="forge-choice__actions">
        <a class="forge-button" href={findPath(slug, artefactId)}>
          {offered || choiceLost ? labels.otherGroup : labels.findGroup}
        </a>
      </div>
    </div>
  )
}

// What the core says the change would do, and the form that asks for exactly that change.
export function AccessReview({
  config,
  t,
  place,
  preview,
  access: { artefactId, change },
}: Common & { preview: AudiencePreview; access: Pick<DelegatedChange, 'artefactId' | 'change'> }) {
  const labels = delegatedAccessLabels(config)
  const { levels } = artefactLabels(config)
  const { audience, namesGroups, written, removed, activeLinks } = preview
  const effect = (before: string, after: string) =>
    before === after ? labels.unchanged(before) : labels.change(before, after)
  const shown = (visibility: Visibility) => t(visibility === 'public' ? 'public' : 'notPublic')
  const inside = (open: boolean) => (open ? labels.everyoneInside : labels.chosenInside)
  const changes = new Map(written.map((group) => [group.reference, group.access]))
  const gone = new Set(removed)
  const current = new Set(audience.groups.map(({ reference }) => reference))
  const hiddenCount = audience.hidden.active + audience.hidden.inactive
  const insideChanged = preview.inheritsAccess !== null && preview.inheritsAccess !== audience.inheritsAccess
  const visibilityChanged = preview.visibility !== audience.visibility
  const groupsChanged = written.length > 0 || removed.length > 0
  const nothing = !insideChanged && !visibilityChanged && !groupsChanged && !change.shareLink
  const hidden = (name: string, value: string | undefined) =>
    value !== undefined && <input type="hidden" name={name} value={value} />
  return (
    <div class="forge-choice__review">
      <Table columns={[labels.item, labels.effect]}>
        {preview.inheritsAccess !== null && (
          <tr>
            <th scope="row">{labels.inside}</th>
            <td>{effect(inside(audience.inheritsAccess), inside(preview.inheritsAccess))}</td>
          </tr>
        )}
        <tr>
          <th scope="row">{labels.visibility}</th>
          <td>{effect(shown(audience.visibility), shown(preview.visibility))}</td>
        </tr>
        {audience.groups.map((group) => (
          <tr>
            <th scope="row">
              <GroupName config={config} group={group} />
            </th>
            <td>
              {gone.has(group.reference)
                ? labels.removed
                : effect(levels[group.access], levels[changes.get(group.reference) ?? group.access])}
              {!group.active && ` · ${labels.archived}`}
            </td>
          </tr>
        ))}
        {written
          .filter(({ reference }) => !current.has(reference))
          .map((group) => (
            <tr>
              <th scope="row">
                <GroupName config={config} group={group} />
              </th>
              <td>{labels.added(levels[group.access])}</td>
            </tr>
          ))}
        {hiddenCount > 0 && (
          <tr>
            <th scope="row">{namesGroups ? labels.hidden : labels.groups}</th>
            <td>
              {!namesGroups
                ? labels.groupsKept
                : change.removeHidden
                  ? labels.hiddenRemoved(hiddenCount)
                  : labels.hiddenKept(hiddenCount)}
              {namesGroups &&
                audience.hidden.inactive > 0 &&
                ` · ${labels.hiddenArchived(audience.hidden.inactive)}`}
            </td>
          </tr>
        )}
        <tr>
          <th scope="row">{labels.links}</th>
          <td>
            {labels.linksKept(activeLinks)}
            {change.shareLink && (
              <>
                <br />
                {labels.linkCreated}
              </>
            )}
          </td>
        </tr>
      </Table>
      <p>
        {contextRankLabels(config).rule}
        {preview.inheritsAccess !== null && ` ${labels.insideHelp}`}
      </p>
      {nothing && <p role="status">{labels.nothing}</p>}
      {(insideChanged || visibilityChanged || groupsChanged) && <p>{labels.ownAccess}</p>}
      <div class="forge-choice__actions">
        {!nothing && (
          <Action
            action="access"
            label={labels.confirm}
            variant="primary"
            path={place.action}
            fields={{
              artefactId,
              visibility: change.visibility ?? '',
              inheritsAccess: change.inheritsAccess === undefined ? '' : change.inheritsAccess ? 'on' : 'off',
              fromVisibility: audience.visibility,
              fromInheritsAccess: audience.inheritsAccess ? 'on' : 'off',
              fromGrants: String(preview.grantsVersion),
              fromLinks: preview.linksMark,
            }}
          >
            {hidden('presentation', change.presentation)}
            {change.groups.map(({ reference, access }) => hidden(grantField, grantValue(reference, access)))}
            {change.removed.map((reference) => hidden(grantField, grantValue(reference, 'remove')))}
            {hidden('removeHidden', change.removeHidden && 'all')}
            {hidden('shareLink', change.shareLink && 'create')}
          </Action>
        )}
        <a class="forge-button" href={place.view}>
          {labels.cancel}
        </a>
      </div>
    </div>
  )
}
