import { shareKeyMax } from '../../core/share-keys'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { ShareLinkCopy } from './copy'
import { delegatedAccessLabels } from './delegated-access-labels'
import { delegatedAccountLabels } from './delegated-account-labels'
import type { DocumentView } from './document-view'
import { Action } from './page'

export const maxShareLabelLength = 200

function ShareLinkList({
  config,
  artefact,
  place,
  t,
  shareLinks,
}: DocumentView & { shareLinks: NonNullable<DocumentView['artefact']['shareLinks']> }) {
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
          const statsPath = `${place.links}/${share.id}`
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
                <a
                  class="forge-button"
                  href={`${statsPath}/open`}
                  target="_blank"
                  rel="noopener"
                  aria-label={`${copy.openLink} — ${label}`}
                >
                  {copy.openLink}
                </a>
                <a class="forge-button" href={statsPath}>
                  {shareVisits.statistics}
                </a>
                <Action
                  action="revoke-share"
                  label={t('revokeShare')}
                  fields={{ ...fields, id: share.id }}
                  path={place.action}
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
      <noscript>
        <p>{copy.copyWithoutScript}</p>
      </noscript>
      <Action
        action="revoke-all"
        label={copy.revokeAll}
        variant="danger"
        fields={{ ...fields, confirmedCount: shareLinks.length }}
        path={place.action}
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

export function ShareLinks(view: DocumentView) {
  const { config, artefact, place, t, customKeys, capable, sharing, delegated } = view
  const { detail: labels } = messages(config)
  const { shareLinks } = artefact
  const closed = capable === false || sharing?.openings.anonymous === false
  return (
    <section>
      <h4>{t('shareLinks')}</h4>
      {(!delegated || shareLinks) && (
        <p class="forge-detail__meta">{labels.activeLinks(artefact.activeShareLinks)}</p>
      )}
      <p>{t('shareWarning')}</p>
      {shareLinks && closed && (
        <p>{sharing ? delegatedAccessLabels(config).linkClosed : messages(config).sharing.missingLink}</p>
      )}
      {shareLinks && !closed && (
        <details class="forge-detail__disclosure">
          <summary>{labels.addLink}</summary>
          <Action
            action="create-share"
            label={t('createShare')}
            fields={{ artefactId: artefact.id }}
            path={place.action}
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
      {shareLinks && shareLinks.length > 0 && <ShareLinkList {...view} shareLinks={shareLinks} />}
    </section>
  )
}
