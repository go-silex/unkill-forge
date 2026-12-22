import type { Config } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import type { ArtefactGroupOption } from '../../core/artefact-group-options'
import { type ArtefactDetails, deletedRetentionMs } from '../../core/artefacts'
import { shareKeyMax } from '../../core/share-keys'
import { time } from '../../dates'
import { type AdminTranslate, messages } from '../../i18n'
import { ArtefactGroupPicker } from './artefact-group-picker'
import { artefactLabels } from './artefact-labels'
import { ShareLinkCopy } from './copy'
import { delegatedAccountLabels } from './delegated-account-labels'
import { Action } from './page'
import { LinkSharingNote } from './sharing-notes'

type SettingsProps = { config: Config; artefact: ArtefactDetails; path: string; t: AdminTranslate }
export const maxShareLabelLength = 200

function ShareLinkList({
  config,
  artefact,
  path,
  t,
  shareLinks,
}: SettingsProps & { shareLinks: NonNullable<ArtefactDetails['shareLinks']> }) {
  const labels = messages(config)
  const { confirmation, detail, shareVisits } = labels
  const copy = artefactLabels(config)
  const fields = { artefactId: artefact.id }
  const answers = config.authority.mode === 'delegated' && {
    refused: delegatedAccountLabels(config).copyRefused,
    outage: labels.sharing.unavailable,
  }
  return (
    <>
      {/* biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree. */}
      <ul class="forge-share-links" role="list">
        {shareLinks.map((share) => {
          const label = share.label || t('unlabeled')
          const statsPath = `${path}/share-links/${share.id}`
          return (
            <li>
              <strong>{label}</strong>
              <p class="forge-detail__meta">
                {t('created')} {time(config, share.createdAt)}
                {share.creator && (
                  <>
                    {' '}
                    {detail.by} {share.creator}
                  </>
                )}
              </p>
              <p class="forge-detail__meta">{shareVisits.counts(share.visits, share.nonBotVisits)}</p>
              <p class="forge-detail__meta">
                {share.lastVisitAt === null ? (
                  shareVisits.none
                ) : (
                  <>
                    {shareVisits.firstVisit} {time(config, share.firstVisitAt)} · {shareVisits.lastVisit}{' '}
                    {time(config, share.lastVisitAt)}
                  </>
                )}
              </p>
              <div class="forge-detail__actions">
                <ShareLinkCopy
                  path={`${statsPath}/copy`}
                  artefactId={artefact.id}
                  labels={{ copy: t('copyShare'), copied: labels.copied, copyFailed: labels.copyFailed }}
                  unavailable={detail.shareUnavailable}
                  {...answers}
                />
                <a class="forge-button" href={statsPath}>
                  {shareVisits.statistics}
                </a>
                <Action
                  action="revoke-share"
                  label={t('revokeShare')}
                  fields={{ ...fields, id: share.id }}
                  path={path}
                  confirm={{
                    title: detail.revokeTitle(label),
                    body: detail.revokeBody,
                    label: t('revokeShare'),
                    cancel: confirmation.cancel,
                  }}
                />
              </div>
            </li>
          )
        })}
      </ul>
      <Action
        action="revoke-all"
        label={copy.revokeAll}
        variant="danger"
        fields={{ ...fields, confirmedCount: shareLinks.length }}
        path={path}
        confirm={{
          title: copy.revokeAllTitle,
          body: copy.revokeAllBody(shareLinks.length),
          label: copy.revokeAll,
          cancel: confirmation.cancel,
        }}
      />
    </>
  )
}

export function ShareLinks(props: SettingsProps & { customKeys: boolean; capable: boolean | null }) {
  const { config, artefact, path, t, customKeys, capable } = props
  const { detail: labels } = messages(config)
  const { shareLinks } = artefact
  return (
    <section class="forge-panel-card">
      <h2>{t('shareLinks')}</h2>
      <strong>{labels.activeLinks(artefact.activeShareLinks)}</strong>
      <p>{t('shareWarning')}</p>
      {shareLinks && (
        <details class="forge-detail__disclosure">
          <summary>{labels.addLink}</summary>
          <LinkSharingNote config={config} capable={capable} reason="missingLink" />
          <Action
            action="create-share"
            label={t('createShare')}
            fields={{ artefactId: artefact.id }}
            path={path}
          >
            <label>
              {t('shareLabel')} <input name="label" maxlength={maxShareLabelLength} />
            </label>
            {customKeys && (
              <label>
                {t('customShare')}{' '}
                <input
                  type="password"
                  name="key"
                  autocomplete="off"
                  maxlength={shareKeyMax}
                  pattern="[A-Za-z0-9_\-]{16,128}"
                />
              </label>
            )}
          </Action>
        </details>
      )}
      {shareLinks && shareLinks.length > 0 && <ShareLinkList {...props} shareLinks={shareLinks} />}
    </section>
  )
}

// Visibility and internal access, shared by the local and the delegated access forms. With
// `changesOnly`, the current value submits as empty: nothing to change.
export function AudienceFields({
  config,
  artefact,
  t,
  changesOnly,
}: Omit<SettingsProps, 'path'> & { changesOnly?: true }) {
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

export function AccessSettings({
  config,
  artefact,
  path,
  t,
  groupOptions,
}: SettingsProps & { groupOptions: ArtefactGroupOption[] }) {
  const { detail: labels } = messages(config)
  const copy = artefactLabels(config)
  const { grantSnapshot } = artefact
  if (grantSnapshot === null) return null
  return (
    <details class="forge-detail__disclosure forge-detail__access">
      <summary>{labels.manageAudience}</summary>
      <Action
        action="access"
        label={labels.save}
        variant="primary"
        fields={{ artefactId: artefact.id, grantSnapshot }}
        path={path}
      >
        <AudienceFields config={config} artefact={artefact} t={t} />
        <ArtefactGroupPicker
          config={config}
          options={groupOptions.filter(({ slug }) => !artefact.groups.some(({ group }) => group === slug))}
        />
        {artefact.groups.some(({ status }) => status === 'archived') && (
          <label>
            {copy.removeArchived}
            <select name="removeGroup">
              <option value="">{copy.keepArchived}</option>
              {artefact.groups
                .filter(({ status }) => status === 'archived')
                .map(({ group }) => (
                  <option value={group}>{group}</option>
                ))}
            </select>
          </label>
        )}
        <label>
          {copy.groupGrants}
          <textarea name="groups" rows={6} spellcheck={false} aria-describedby="forge-group-grants-help">
            {artefact.groups.map(({ group, access }) => `${group} ${access}`).join('\n')}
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

export function TagSettings({ artefact, path, t }: SettingsProps) {
  return (
    <section class="forge-panel-card">
      <h2>{t('tags')}</h2>
      <p id="forge-tags-help">{t('tagsHelp')}</p>
      <Action action="tags" label={t('saveTags')} fields={{ artefactId: artefact.id }} path={path}>
        <label>
          {t('tags')}{' '}
          <input name="tags" value={artefact.tags.join(', ')} aria-describedby="forge-tags-help" />
        </label>
      </Action>
    </section>
  )
}

export function ManagerSettings({ config, artefact, path, t }: SettingsProps) {
  const { confirmation, detail: labels } = messages(config)
  const fields = { artefactId: artefact.id }
  return (
    <>
      <section class="forge-panel-card">
        <h2>{t('rename')}</h2>
        <p>{labels.renameHint}</p>
        <Action action="rename" label={t('rename')} fields={fields} path={path}>
          <label>
            {t('newSlug')} <input name="slug" required maxlength={64} />
          </label>
        </Action>
      </section>
      <section class="forge-panel-card">
        <h2>{t('delete')}</h2>
        <p>{t('deleteHelp')}</p>
        <Action
          action="delete"
          variant="danger"
          label={t('delete')}
          fields={fields}
          path={path}
          confirm={{
            title: confirmation.deleteTitle(artefact.title.trim() || artefact.slug),
            body: confirmation.deleteBody(deletedRetentionMs / (24 * 60 * 60 * 1_000)),
            label: confirmation.deleteLabel,
            cancel: confirmation.cancel,
          }}
        />
      </section>
    </>
  )
}
