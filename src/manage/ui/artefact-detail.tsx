import { deletedRetentionMs } from '../../core/artefacts'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { nextPage } from './admin-browser'
import { artefactLabels } from './artefact-labels'
import { OwnerTransfer } from './artefact-owners'
import { RevisionFiles, RevisionMessage } from './artefact-revisions'
import { DocumentAccess } from './artefact-sharing'
import { ArchivedNotice, ArchiveSettings } from './document-archive'
import { DocumentFields, otherTags } from './document-fields'
import { OutsideHistory } from './document-history'
import { lifecycleLabels } from './document-lifecycle-labels'
import type { DocumentView } from './document-view'
import { Action, AudienceBadges, Badge, pageLink } from './page'

function RevisionHistory({ config, t, place, artefact, delegated, history }: DocumentView) {
  const { confirmation, detail: labels } = messages(config)
  const copy = artefactLabels(config)
  const revisions = history.revisions.filter(({ number }) => number < artefact.revision)
  return revisions.length > 0 ? (
    // biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree.
    <ol class="forge-versions" role="list">
      {revisions.map((entry) => (
        <li class="forge-version">
          <div>
            <strong>{labels.version(entry.number)}</strong>
            {entry.message && <RevisionMessage message={entry.message} label={labels.fullMessage} />}
            <p class="forge-detail__meta">
              {time(config, entry.createdAt)} · {entry.author}
            </p>
          </div>
          {!delegated && artefact.access !== 'reader' && (
            <Action
              action="restore-revision"
              label={t('restoreRevision')}
              path={place.action}
              fields={{ revision: entry.number, artefactId: artefact.id }}
              sheet={{
                title: copy.restoreTitle(entry.number),
                body: copy.restoreBody,
                label: t('restoreRevision'),
                cancel: confirmation.cancel,
              }}
            />
          )}
        </li>
      ))}
    </ol>
  ) : (
    <p class="forge-empty">{t('noResults')}</p>
  )
}

function TagSettings(view: DocumentView) {
  const { config, artefact, place, t } = view
  const label = config.catalogueFacets.length ? lifecycleLabels(config).otherTags : t('tags')
  return (
    <section class="forge-panel-card">
      <h3>{label}</h3>
      <p id="forge-tags-help">{t('tagsHelp')}</p>
      <Action action="tags" label={t('saveTags')} fields={{ artefactId: artefact.id }} path={place.action}>
        <label>
          {label} <input name="tags" value={otherTags(view).join(', ')} aria-describedby="forge-tags-help" />
        </label>
      </Action>
    </section>
  )
}

function ManagerSettings(view: DocumentView) {
  const { config, artefact, place, t } = view
  const { confirmation, detail: labels } = messages(config)
  const fields = { artefactId: artefact.id }
  return (
    <>
      <section class="forge-panel-card">
        <h3>{t('rename')}</h3>
        <p>{labels.renameHint}</p>
        <Action
          action="rename"
          label={t('rename')}
          fields={fields}
          path={place.action}
          sheet={{
            title: t('rename'),
            body: labels.renameHint,
            label: t('rename'),
            cancel: confirmation.cancel,
          }}
        >
          <label>
            {t('newSlug')} <input name="slug" required maxlength={64} />
          </label>
        </Action>
      </section>
      <ArchiveSettings {...view} />
      <section class="forge-panel-card">
        <h3>{t('delete')}</h3>
        <p>{t('deleteHelp')}</p>
        <Action
          action="delete"
          variant="danger"
          label={t('delete')}
          fields={fields}
          path={place.action}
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

function fileCount(count: number, label: (count: number | '200+') => string) {
  return label(count === 201 ? '200+' : count)
}

// The facts of a document, its versions and files and, for an Editor, its advanced settings.
export function DocumentDetails(view: DocumentView) {
  const { config, t, place, artefact, delegated, history, eligibleOwners, query, cursors } = view
  const { detail: labels } = messages(config)
  const audience = artefactLabels(config)
  const { revisionMeta } = artefact
  const files = revisionMeta && fileCount(revisionMeta.fileCount, labels.fileCount)
  const params = new URLSearchParams(place.params)
  if (cursors.files) params.set('files', cursors.files)
  if (cursors.revisions) params.set('revisions', cursors.revisions)
  if (cursors.sharing) params.set('sharing', cursors.sharing)
  const paged = new URLSearchParams(params)
  if (query && artefact.canTransfer) paged.set('ownerQuery', query)
  return (
    <div class="forge-detail">
      <dl class="forge-detail__audience">
        <dt>{audience.owner}</dt>
        <dd>
          {artefact.owner.name}{' '}
          {artefact.owner.active === false && <Badge variant="warn">{audience.inactive}</Badge>}
        </dd>
        <dt>{t('created')}</dt>
        <dd>{time(config, artefact.createdAt)}</dd>
        <dt>{t('updated')}</dt>
        <dd>{time(config, artefact.updatedAt)}</dd>
        <dt>{t('slug')}</dt>
        <dd>
          <code>{artefact.slug}</code>
        </dd>
      </dl>
      <DocumentFields {...view} />
      <section class="forge-panel-card forge-detail__current">
        <h3>{t('currentRevision')}</h3>
        <strong>{labels.version(artefact.revision)}</strong>
        {revisionMeta?.message && (
          <RevisionMessage message={revisionMeta.message} label={labels.fullMessage} />
        )}
        {revisionMeta && (
          <p class="forge-detail__meta">
            {time(config, revisionMeta.createdAt)} · {revisionMeta.author} · {files}
          </p>
        )}
        <p>
          {artefact.entryPath === 'index.html'
            ? audience.linkStays
            : audience.linkStaysWithEntry(artefact.entryPath)}
        </p>
        <p>
          <a href={artefact.url}>{labels.openWithoutComments}</a>
        </p>
      </section>
      <details class="forge-detail__disclosure" open={!!cursors.revisions}>
        <summary>{t('revisions')}</summary>
        <RevisionHistory {...view} />
        {nextPage(place.path, history.nextCursor, t('nextRevisions'), paged, 'revisions')}
      </details>
      <details class="forge-detail__disclosure" open={!!cursors.files}>
        <summary>{t('files')}</summary>
        <RevisionFiles {...{ artefact, readBase: `${config.readOrigin}/a/${artefact.slug}/`, labels, t }} />
        {nextPage(place.path, artefact.nextCursor, t('nextFiles'), paged, 'files')}
      </details>
      <OutsideHistory view={view} params={paged} />
      {artefact.access !== 'reader' && (
        <details class="forge-detail__disclosure" open={!!query}>
          <summary>{labels.settings}</summary>
          <div class="forge-detail__aside">
            {delegated && artefact.canTransfer && pageLink(place.owner, audience.transfer)}
            {eligibleOwners && (
              <section class="forge-panel-card">
                <h3>{audience.transfer}</h3>
                <OwnerTransfer
                  {...{ config, t, artefact, query, params, path: place.path, action: place.action }}
                  owners={eligibleOwners}
                />
              </section>
            )}
            <TagSettings {...view} />
            {artefact.access === 'manager' && <ManagerSettings {...view} />}
          </div>
        </details>
      )}
    </div>
  )
}

// The separate page of a document, with the content of both panels, until #450 retires it.
export function ArtefactDetail({ preview, ...view }: DocumentView & { preview?: string }) {
  const { config, artefact, t } = view
  const { detail: labels } = messages(config)
  const copy = artefactLabels(config)
  return (
    <div class="forge-detail-page">
      <ArchivedNotice view={view} place={view.place} />
      <div class="forge-detail__meta">
        <AudienceBadges
          config={config}
          scope={artefact.scope}
          shared={artefact.activeShareLinks > 0}
          t={t}
          groupsKnown={artefact.access === 'manager'}
        />
      </div>
      <div class="forge-detail__actions">
        <a class="forge-button forge-button--primary" href={roomPath(artefact.slug)}>
          {labels.readAndComment}
        </a>
      </div>
      <section class="forge-detail">
        {preview && (
          <a class="forge-detail__cover" href={roomPath(artefact.slug)} aria-label={labels.readAndComment}>
            <img
              class="forge-detail__preview"
              src={preview}
              alt=""
              width="1600"
              height="900"
              decoding="async"
            />
          </a>
        )}
        <h2>{copy.roomDetails}</h2>
        <DocumentDetails {...view} />
      </section>
      <section>
        <h2>{labels.effectiveAudience}</h2>
        <DocumentAccess {...view} />
      </section>
    </div>
  )
}
