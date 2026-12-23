import type { Config } from '../../config'
import type { ArtefactDetails } from '../../core/artefacts'
import type { AudiencePreview } from '../../core/delegated-audience-preview'
import type { OfferedAudience } from '../../core/delegated-audience-view'
import type { DocumentSharing } from '../../core/document-sharing'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { AudienceFields } from './audience-fields'
import { contextualAccessLabels } from './contextual-access-labels'
import { creationLabels } from './creation-labels'
import { GroupChoices, GroupName } from './delegated-access'
import { type ContextualChange, grantField, grantValue } from './delegated-access-form'
import { delegatedAccessLabels } from './delegated-access-labels'
import { Action, Table } from './page'

// Sharing under contract version 2, as the core described it for this operation. These views hide or disable
// what a write would refuse, and say why; every write decides again.

type Common = { config: Config; t: AdminTranslate; path: string }
// The ID keeps the search on this document if its slug names another one by then.
const findPath = (slug: string, id: string) =>
  `/groups?${new URLSearchParams({ artefact: slug, artefactId: id })}`

// The document's context, apart from its owner and audience, and each fact about the actor in it.
export function DocumentContext({
  config,
  sharing,
  manager,
}: {
  config: Config
  sharing: DocumentSharing
  manager: boolean
}) {
  const labels = contextualAccessLabels(config)
  const { attachment, context, receivesInternal, openings } = sharing
  const facts: [string, boolean][] = [
    [labels.receives, receivesInternal],
    [labels.internal, openings.internal],
    [labels.identified, openings.identified],
    [labels.anonymous, openings.anonymous],
  ]
  return (
    <section class="forge-panel-card" aria-labelledby="document-context">
      <h2 id="document-context">{labels.context}</h2>
      {context ? (
        <>
          <p>
            <strong>{creationLabels(config).kinds[context.kind]}</strong> <code dir="ltr">{context.ref}</code>
          </p>
          <dl class="forge-detail__audience">
            {facts.map(([label, held]) => (
              <>
                <dt>{label}</dt>
                <dd>{held ? labels.yes : labels.no}</dd>
              </>
            ))}
          </dl>
          <p>{labels.independent}</p>
        </>
      ) : (
        <p>{attachment === 'none' ? labels.none : labels.detached}</p>
      )}
      {!manager && <p>{labels.managersOnly}</p>}
    </section>
  )
}

// Visibility, internal access and a new link; with an `audience`, the groups it shows too.
function AccessForm({
  config,
  t,
  path,
  artefact,
  sharing: { openings },
  audience,
}: Common & {
  artefact: Pick<ArtefactDetails, 'id' | 'visibility' | 'internalAccess'>
  sharing: DocumentSharing
  audience?: OfferedAudience
}) {
  const labels = contextualAccessLabels(config)
  return (
    <Action
      action="review-access"
      label={labels.review}
      variant="primary"
      path={`${path}/access`}
      fields={{ artefactId: artefact.id, ...(audience && { presentation: audience.presentation }) }}
    >
      <AudienceFields
        config={config}
        artefact={artefact}
        t={t}
        changesOnly
        closed={{
          public: openings.anonymous ? undefined : labels.publicClosed,
          internal: openings.internal ? undefined : labels.internalClosed,
        }}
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

// On the document's page, whose read names no group: seeing them is a step of its own.
export function ContextualAccess({
  config,
  t,
  path,
  artefact,
  sharing,
}: Common & { artefact: ArtefactDetails; sharing: DocumentSharing }) {
  const labels = contextualAccessLabels(config)
  return (
    <>
      {sharing.attachment === 'attached' && <p>{labels.internalReach}</p>}
      <p>{artefact.audience?.hasGroups ? labels.hasGroups : labels.noGroups}</p>
      <details class="forge-detail__disclosure forge-detail__access" id="access">
        <summary>{messages(config).detail.manageAudience}</summary>
        {sharing.attachment !== 'none' && (
          <>
            <p>{labels.groupsSeparate}</p>
            <div class="forge-detail__actions">
              {artefact.audience?.hasGroups && (
                <Action
                  action="review-groups"
                  label={labels.changeGroups}
                  path={`${path}/access`}
                  fields={{ artefactId: artefact.id }}
                />
              )}
              <a class="forge-button" href={findPath(artefact.slug, artefact.id)}>
                {labels.findGroup}
              </a>
            </div>
          </>
        )}
        <AccessForm {...{ config, t, path, artefact, sharing }} />
      </details>
    </>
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
  const labels = contextualAccessLabels(config)
  const shared = delegatedAccessLabels(config)
  const { visibility, internalAccess, groups, offered, hidden, choiceLost, powerMissing } = audience
  const hiddenCount = hidden.active + hidden.inactive
  return (
    <div class="forge-choice__review">
      {choiceLost && <p role="alert">{powerMissing ? labels.powerMissing : shared.choiceLost}</p>}
      <section class="forge-panel-card forge-detail__access">
        <h2>{messages(config).detail.manageAudience}</h2>
        {!groups.length && !hiddenCount && !offered && <p>{labels.noGroups}</p>}
        {hiddenCount > 0 && <p>{shared.hidden(hiddenCount, hidden.active, hidden.inactive)}</p>}
        <AccessForm {...form} artefact={{ id: artefactId, visibility, internalAccess }} audience={audience} />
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
  path,
  preview,
  access: { artefactId, change },
}: Common & { preview: AudiencePreview; access: Pick<ContextualChange, 'artefactId' | 'change'> }) {
  const labels = contextualAccessLabels(config)
  const { levels } = artefactLabels(config)
  const { audience, namesGroups, written, removed, activeLinks } = preview
  const effect = (before: string, after: string) =>
    before === after ? labels.unchanged(before) : labels.change(before, after)
  const changes = new Map(written.map((group) => [group.reference, group.access]))
  const gone = new Set(removed)
  const current = new Set(audience.groups.map(({ reference }) => reference))
  const hiddenCount = audience.hidden.active + audience.hidden.inactive
  const internalChanged = preview.internalAccess !== audience.internalAccess
  const visibilityChanged = preview.visibility !== audience.visibility
  const groupsChanged = written.length > 0 || removed.length > 0
  const nothing = !internalChanged && !visibilityChanged && !groupsChanged && !change.shareLink
  const hidden = (name: string, value: string | undefined) =>
    value !== undefined && <input type="hidden" name={name} value={value} />
  return (
    <div class="forge-choice__review">
      <Table columns={[labels.item, labels.effect]}>
        <tr>
          <th scope="row">{labels.visibility}</th>
          <td>{effect(t(audience.visibility), t(preview.visibility))}</td>
        </tr>
        <tr>
          <th scope="row">{labels.internalAccess}</th>
          <td>{effect(levels[audience.internalAccess], levels[preview.internalAccess])}</td>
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
      {nothing && <p role="status">{labels.nothing}</p>}
      {(internalChanged || visibilityChanged || groupsChanged) && <p>{labels.ownAccess}</p>}
      <div class="forge-choice__actions">
        {!nothing && (
          <Action
            action="access"
            label={labels.confirm}
            variant="primary"
            path={path}
            fields={{
              artefactId,
              visibility: change.visibility ?? '',
              internalAccess: change.internalAccess ?? '',
              fromVisibility: audience.visibility,
              fromInternalAccess: audience.internalAccess,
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
        <a class="forge-button" href={path}>
          {labels.cancel}
        </a>
      </div>
    </div>
  )
}
