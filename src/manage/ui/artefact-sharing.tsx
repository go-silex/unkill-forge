import type { Config } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import type { DocumentSharing } from '../../core/document-sharing'
import { messages } from '../../i18n'
import { ArtefactGroupPicker } from './artefact-group-picker'
import { artefactLabels } from './artefact-labels'
import { VisibilityField } from './audience-fields'
import { contextRankLabels } from './context-rank-labels'
import { CopyField } from './copy'
import { creationLabels } from './creation-labels'
import { DelegatedAccess } from './delegated-access'
import { delegatedAccessLabels } from './delegated-access-labels'
import type { DocumentView } from './document-view'
import { groupKindLabel } from './group-labels'
import { Action, Badge } from './page'
import { ShareLinks } from './share-links'
import { SharingNote } from './sharing-notes'

type Affiliation = DocumentView['artefact']['groups'][number]['affiliation']
const maxNamedGroups = 3

// Who can read the document now, in one sentence, from the facts the rest of the panel shows.
function readersSentence({ config, artefact, sharing, delegated, internal, readers }: DocumentView) {
  const copy = artefactLabels(config).readers
  if (readers.level.scope === 'public') return copy.public
  const active = artefact.groups.filter(({ status }) => status === 'active')
  const named = internal && !delegated && active.length <= maxNamedGroups
  const who = [
    ...(delegated
      ? [
          copy.admins,
          // Without `sharing`, the reader is not told whether the document has a context: neither are they here.
          ...(!sharing
            ? [...(artefact.inheritsAccess ? [copy.possibleContext] : []), copy.possibleOwner]
            : sharing.attachment === 'none'
              ? []
              : [...(artefact.inheritsAccess ? [copy.context] : []), copy.attachedOwner]),
        ]
      : artefact.internalAccess === 'none'
        ? [...(artefact.owner.active ? [copy.owner] : []), copy.admins]
        : [copy.team]),
    ...(named ? active.map(({ name }) => name) : readers.grouped ? [copy.groups] : []),
    ...(readers.level.shared ? [copy.links] : []),
  ]
  return copy.sentence(new Intl.ListFormat(config.locale, { type: 'conjunction' }).format(who))
}

function Groups({ config, artefact, affiliation }: DocumentView & { affiliation: Affiliation }) {
  const copy = artefactLabels(config)
  const groups = artefact.groups.filter((group) => group.affiliation === affiliation)
  if (!groups.length) return null
  const list = (
    <ul class="forge-group-grants">
      {groups.map(({ group, access, kind, status }) => (
        <li>
          <code>{group}</code> · {groupKindLabel(config, kind)} · {copy.levels[access]}{' '}
          {status === 'archived' && <Badge variant="warn">{copy.archivedGrant}</Badge>}
        </li>
      ))}
    </ul>
  )
  return groups.length <= maxNamedGroups ? (
    <>
      <p>{copy.groupGrants}</p>
      {list}
    </>
  ) : (
    <details>
      <summary>{messages(config).detail.groupCount(groups.length)}</summary>
      {list}
    </details>
  )
}

// Delegated: the document's context, and each fact about the actor in it.
function DocumentContext({ config, sharing }: { config: Config; sharing: DocumentSharing }) {
  const labels = delegatedAccessLabels(config)
  const { attachment, context, inheritedRank, openings } = sharing
  const answer = (held: boolean) => (held ? labels.yes : labels.no)
  const facts: [string, string][] = [
    [contextRankLabels(config).rank, artefactLabels(config).levels[inheritedRank]],
    [labels.internal, answer(openings.internal)],
    [labels.identified, answer(openings.identified)],
    [labels.anonymous, answer(openings.anonymous)],
  ]
  return (
    <>
      <h4>{labels.context}</h4>
      {context ? (
        <>
          <p>
            <strong>{creationLabels(config).kinds[context.kind]}</strong> <code dir="ltr">{context.ref}</code>
          </p>
          <dl class="forge-detail__audience">
            {facts.map(([label, value]) => (
              <>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </>
            ))}
          </dl>
          <p>{labels.independent}</p>
        </>
      ) : (
        <p>{attachment === 'none' ? labels.none : labels.detached}</p>
      )}
    </>
  )
}

// Each form submits only what it shows, so that saving one choice never restores an older other one.
function InternalLevel({ config, artefact, place }: DocumentView) {
  const copy = artefactLabels(config)
  const { grantSnapshot, internalAccess } = artefact
  if (internalAccess === undefined) return <p>{contextRankLabels(config).rule}</p>
  if (grantSnapshot === null)
    return (
      <dl class="forge-detail__audience">
        <dt>{copy.internalAccess}</dt>
        <dd>{copy.levels[internalAccess]}</dd>
      </dl>
    )
  // Where every document must keep an internal level, `none` is not a choice. A document restricted before
  // that shows its state first, so that the browser asks for a level before it sends the form.
  const levels = internalAccessValues.filter((value) => value !== 'none' || !config.requireInternalAccess)
  return (
    <Action
      action="access"
      label={copy.saveLevel}
      variant="primary"
      fields={{ artefactId: artefact.id, grantSnapshot }}
      path={place.action}
    >
      <label>
        {copy.internalAccess}{' '}
        <select name="internalAccess" required>
          {!levels.includes(internalAccess) && (
            <option value="" selected>
              {copy.keepRestricted}
            </option>
          )}
          {levels.map((value) => (
            <option value={value} selected={internalAccess === value}>
              {copy.levels[value]}
            </option>
          ))}
        </select>
      </label>
    </Action>
  )
}

function GroupGrants({ config, artefact, groupOptions, capable, place }: DocumentView) {
  const copy = artefactLabels(config)
  const { grantSnapshot, groups } = artefact
  if (grantSnapshot === null) return null
  const archived = groups.filter(({ status }) => status === 'archived')
  return (
    <details class="forge-detail__disclosure forge-detail__access">
      <summary>{copy.changeGroups}</summary>
      <Action
        action="access"
        label={copy.saveGroups}
        variant="primary"
        fields={{ artefactId: artefact.id, grantSnapshot }}
        path={place.action}
      >
        <ArtefactGroupPicker
          config={config}
          options={groupOptions.filter(
            ({ slug, affiliation }) =>
              (capable !== false || affiliation === 'internal') &&
              !groups.some(({ group }) => group === slug),
          )}
        />
        {archived.length > 0 && (
          <label>
            {copy.removeArchived}
            <select name="removeGroup">
              <option value="">{copy.keepArchived}</option>
              {archived.map(({ group }) => (
                <option value={group}>{group}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          {copy.groupGrants}
          <textarea name="groups" rows={6} spellcheck={false} aria-describedby="forge-group-grants-help">
            {groups.map(({ group, access }) => `${group} ${access}`).join('\n')}
          </textarea>
        </label>
        <p id="forge-group-grants-help" class="forge-audience-help">
          {copy.groupGrantsHelp(maxGroupGrants)} {copy.groupGrantsExample} <code>partner-team reader</code>.{' '}
          <a href="/groups">{copy.browseGroups}</a>.
        </p>
      </Action>
    </details>
  )
}

function PublicAccess({ config, artefact, capable, place, t }: DocumentView) {
  const copy = artefactLabels(config)
  const { grantSnapshot, visibility } = artefact
  return (
    <section>
      <h4>{copy.publicAccess}</h4>
      {grantSnapshot === null ? (
        <p>{t(visibility === 'public' ? 'public' : 'notPublic')}</p>
      ) : (
        <Action
          action="access"
          label={copy.savePublic}
          variant="primary"
          fields={{ artefactId: artefact.id, grantSnapshot }}
          path={place.action}
        >
          <VisibilityField
            config={config}
            current={visibility}
            t={t}
            publicClosed={capable === false ? copy.publicClosed : undefined}
          />
        </Action>
      )}
    </section>
  )
}

// Who has access and, for a Manager, every control that changes it.
export function DocumentAccess(view: DocumentView) {
  const { config, artefact, sharing, delegated, capable, place, readers, t } = view
  const copy = artefactLabels(config)
  const labels = messages(config)
  const { detail } = labels
  const manager = artefact.access === 'manager'
  return (
    <div class="forge-detail">
      <p class="forge-detail__readers">{readersSentence(view)}</p>
      <dl class="forge-detail__audience">
        <dt>{copy.accessLevel}</dt>
        <dd>{copy.levels[artefact.access]}</dd>
      </dl>
      {!manager && <p>{delegatedAccessLabels(config).managersOnly}</p>}
      <section class="forge-panel-card">
        <h3>{copy.inside}</h3>
        <InternalLevel {...view} />
        <Groups {...view} affiliation="internal" />
        {sharing && <DocumentContext config={config} sharing={sharing} />}
        <h4>{detail.canonicalAddress}</h4>
        <p>{artefact.visibility === 'public' ? detail.canonicalPublic : detail.canonicalRestricted}</p>
        <CopyField value={artefact.url} labels={{ ...labels, copy: detail.copyAddress }} />
      </section>
      {sharing && manager && <DelegatedAccess {...{ config, t, place, artefact, sharing }} />}
      <section class="forge-panel-card">
        <h3>{copy.outside}</h3>
        <SharingNote config={config} capable={capable} />
        {delegated ? (
          <p>
            {readers.outside === 'anyone'
              ? copy.readers.public
              : readers.outside
                ? copy.outsideGroups
                : copy.noOutsideGroup}{' '}
            {manager && <a href="#access">{detail.manageAudience}</a>}
          </p>
        ) : (
          <section>
            <h4>{copy.groups}</h4>
            {artefact.groups.length === 0 && <p>{copy.noGroupGrants}</p>}
            <Groups {...view} affiliation="external" />
            <GroupGrants {...view} />
          </section>
        )}
        <ShareLinks {...view} />
        {!delegated && <PublicAccess {...view} />}
      </section>
    </div>
  )
}
