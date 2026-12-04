import type { Config } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { type ArtefactDetails, deletedRetentionMs } from '../../core/artefacts'
import { shareKeyMax } from '../../core/share-keys'
import { time } from '../../dates'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels, audienceLabel } from './artefact-labels'
import { Action } from './page'

type SettingsProps = { config: Config; artefact: ArtefactDetails; path: string; t: AdminTranslate }
export const maxShareLabelLength = 200

function ShareLinks({ config, artefact, path, t, customKeys }: SettingsProps & { customKeys: boolean }) {
  const { shareLinks } = artefact
  if (!shareLinks) return null
  const { confirmation, detail: labels, shareVisits } = messages(config)
  const copy = artefactLabels(config)
  const fields = { artefactId: artefact.id }
  return (
    <section class="forge-panel-card">
      <h2>{t('shareLinks')}</h2>
      <p>{t('shareWarning')}</p>
      {shareLinks.length ? (
        <>
          {/* biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree. */}
          <ul class="forge-share-links" role="list">
            {shareLinks.map((share) => {
              const label = share.label || t('unlabeled')
              return (
                <li>
                  <strong>{label}</strong>
                  <p class="forge-detail__meta">
                    {t('created')} {time(config, share.createdAt)}
                    {share.creator && (
                      <>
                        {' '}
                        {labels.by} {share.creator}
                      </>
                    )}
                  </p>
                  <p class="forge-detail__meta">
                    <span aria-hidden="true">•••• · </span>
                    {labels.maskedLink}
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
                    <a class="forge-button" href={`${path}/share-links/${share.id}`}>
                      {shareVisits.statistics}
                    </a>
                    <Action
                      action="reveal-share"
                      label={t('showShare')}
                      fields={{ ...fields, id: share.id }}
                      path={path}
                    />
                    <Action
                      action="revoke-share"
                      label={t('revokeShare')}
                      fields={{ ...fields, id: share.id }}
                      path={path}
                      confirm={{
                        title: labels.revokeTitle(label),
                        body: labels.revokeBody,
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
      ) : (
        <p class="forge-empty">{copy.emptyShares}</p>
      )}
      <details>
        <summary>{labels.addLink}</summary>
        <Action action="create-share" label={t('createShare')} fields={fields} path={path}>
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
    </section>
  )
}

export function AccessSettings({ config, artefact, path, t }: SettingsProps) {
  const { detail: labels } = messages(config)
  const copy = artefactLabels(config)
  const { grantSnapshot } = artefact
  return (
    <section class="forge-panel-card">
      <h2>{labels.access}</h2>
      <p>{audienceLabel(config, t, artefact.scope)}</p>
      {grantSnapshot !== null ? (
        <Action
          action="access"
          label={labels.save}
          variant="primary"
          fields={{ artefactId: artefact.id, grantSnapshot }}
          path={path}
        >
          <label>
            {t('visibility')}{' '}
            <select name="visibility" aria-describedby="forge-visibility-help">
              <option value="private" selected={artefact.visibility === 'private'}>
                {t('private')}
              </option>
              <option value="public" selected={artefact.visibility === 'public'}>
                {t('public')}
              </option>
            </select>
          </label>
          <label>
            {copy.internalAccess}{' '}
            <select name="internalAccess">
              {internalAccessValues.map((level) => (
                <option value={level} selected={artefact.internalAccess === level}>
                  {copy.levels[level]}
                </option>
              ))}
            </select>
          </label>
          <p id="forge-visibility-help">{copy.visibilityHelp}</p>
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
      ) : (
        <>
          <p>
            {copy.internalAccess}: {copy.levels[artefact.internalAccess]}
          </p>
          <p>{artefact.groups.length ? copy.groupGrants : copy.noGroupGrants}</p>
          {artefact.groups.length > 0 && (
            <ul class="forge-group-grants">
              {artefact.groups.map(({ group, access }) => (
                <li key={group}>
                  <code>{group}</code> · {copy.levels[access]}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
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

export function ManagerSettings(props: SettingsProps & { customKeys: boolean }) {
  const { config, artefact, path, t } = props
  const { confirmation, detail: labels } = messages(config)
  const fields = { artefactId: artefact.id }
  return (
    <>
      <ShareLinks {...props} />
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
