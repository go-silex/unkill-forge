import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import type { ArtefactGroupOption } from '../../core/artefact-group-options'
import type { RevisionSummary } from '../../core/artefact-queries'
import type { ArtefactDetails, EligibleOwner } from '../../core/artefacts'
import type { OfferedAudience } from '../../core/delegated-audience'
import { encodeFilePath } from '../../core/revision-entry'
import { time } from '../../dates'
import { type AdminTranslate, type DetailLabels, messages } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { TagChips } from '../../tag-chips'
import { artefactLabels } from './artefact-labels'
import { OwnerTransfer } from './artefact-owners'
import { AccessSettings, ManagerSettings, ShareLinks, TagSettings } from './artefact-settings'
import { CopyField } from './copy'
import { DelegatedAccess } from './delegated-access'
import { groupKindLabel } from './group-labels'
import { Action, AudienceBadges, Badge, Table } from './page'
import { SharingNote } from './sharing-notes'

type DetailProps = {
  config: Config
  artefact: ArtefactDetails
  path: string
  t: AdminTranslate
  groupOptions: ArtefactGroupOption[]
  // Delegated, only controls backed by operations on its facts show (#353, #354, #355).
  delegated?: boolean
  // Whether a Manager may open external access; null when nothing restricts it.
  capable: boolean | null
  // The audience a delegated Manager may edit.
  audience?: OfferedAudience
}

function EffectiveAudience(props: DetailProps) {
  const { config, artefact, delegated, audience, capable } = props
  const { detail: labels } = messages(config)
  const copy = artefactLabels(config)
  const grants = (
    <ul class="forge-group-grants">
      {artefact.groups.map(({ group, access, kind, status }) => (
        <li key={group}>
          <code>{group}</code> · {groupKindLabel(config, kind)} · {copy.levels[access]}{' '}
          {status === 'archived' && <Badge variant="warn">{copy.archivedGrant}</Badge>}
        </li>
      ))}
    </ul>
  )
  return (
    <section class="forge-panel-card">
      <h2>{labels.effectiveAudience}</h2>
      <dl class="forge-detail__audience">
        <dt>{copy.internalAccess}</dt>
        <dd>{copy.levels[artefact.internalAccess]}</dd>
        <dt>{copy.accessLevel}</dt>
        <dd>{copy.levels[artefact.access]}</dd>
      </dl>
      {!delegated &&
        (artefact.groups.length === 0 ? (
          <p>{copy.noGroupGrants}</p>
        ) : artefact.groups.length <= 3 ? (
          <>
            <p>{copy.groupGrants}</p>
            {grants}
          </>
        ) : (
          <details>
            <summary>{labels.groupCount(artefact.groups.length)}</summary>
            {grants}
          </details>
        ))}
      <SharingNote config={config} capable={capable} />
      {!delegated && <AccessSettings {...props} />}
      {audience && <DelegatedAccess {...props} audience={audience} />}
    </section>
  )
}

function RevisionMessage({ message, label }: { message: string; label: string }) {
  return message.length > 160 ? (
    <>
      <p>{message.slice(0, 160).toWellFormed()}…</p>
      <details>
        <summary>{label}</summary>
        <p>{message}</p>
      </details>
    </>
  ) : (
    <p>{message}</p>
  )
}

function RevisionFiles({
  artefact,
  readBase,
  labels,
  t,
}: {
  artefact: ArtefactDetails
  readBase: string
  labels: DetailLabels
  t: AdminTranslate
}) {
  return artefact.files.length > 0 ? (
    <Table columns={[t('file'), { secondary: t('type') }, t('size')]}>
      {artefact.files.map((file) => (
        <tr>
          <td title={file.path}>
            <a href={readBase + encodeFilePath(file.path)}>
              <code>{file.path}</code>
            </a>
            {file.path === artefact.entryPath && (
              <>
                {' '}
                <Badge variant="entry">{labels.entryPage}</Badge>
              </>
            )}
          </td>
          <td class="forge-col--secondary" title={file.type}>
            {file.type}
          </td>
          <td>{file.size}</td>
        </tr>
      ))}
    </Table>
  ) : (
    <p class="forge-empty">{t('noResults')}</p>
  )
}

function RevisionHistory({
  revisions,
  artefact,
  config,
  t,
  path,
  delegated,
}: DetailProps & { revisions: RevisionSummary[] }) {
  const { detail: labels } = messages(config)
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
              path={path}
              fields={{ revision: entry.number, artefactId: artefact.id }}
            />
          )}
        </li>
      ))}
    </ol>
  ) : (
    <p class="forge-empty">{t('noResults')}</p>
  )
}

export function ArtefactDetail({
  config,
  artefact,
  path,
  t,
  preview,
  revisions,
  filesNext,
  revisionsNext,
  eligibleOwners,
  params,
  query,
  customKeys,
  groupOptions,
  delegated,
  capable,
  audience: grantable,
}: DetailProps & {
  // The cover's address, as the page's decision issued it.
  preview?: string
  revisions: RevisionSummary[]
  filesNext: Child
  revisionsNext: Child
  eligibleOwners?: readonly EligibleOwner[]
  params: URLSearchParams
  query: string
  customKeys: boolean
}) {
  const copy = messages(config)
  const { detail: labels } = copy
  const audience = artefactLabels(config)
  const settings = { config, artefact, path, t, groupOptions, capable }
  const readBase = `${config.readOrigin}/a/${artefact.slug}/`
  const { revisionMeta } = artefact
  const fileCount =
    revisionMeta && labels.fileCount(revisionMeta.fileCount === 201 ? '200+' : revisionMeta.fileCount)
  return (
    <div class="forge-detail">
      <div class="forge-detail__meta">
        <AudienceBadges config={config} scope={artefact.scope} shared={artefact.activeShareLinks > 0} t={t} />
        <span>
          {audience.owner}: {artefact.owner.name}{' '}
          {!artefact.owner.active && <Badge variant="warn">{audience.inactive}</Badge>}
        </span>
        <span>
          v{artefact.revision}
          {revisionMeta && (
            <>
              {' '}
              {labels.by} {revisionMeta.author} · {time(config, revisionMeta.createdAt)}
            </>
          )}
        </span>
        <span>
          {t('updated')} {time(config, artefact.updatedAt)}
        </span>
        {fileCount && <span>{fileCount}</span>}
        <TagChips tags={artefact.tags} />
      </div>
      <div class="forge-detail__actions">
        <a class="forge-button forge-button--primary" href={roomPath(artefact.slug)}>
          {labels.readAndComment}
        </a>
        <a class="forge-button" href={artefact.url}>
          {labels.openWithoutComments}
        </a>
      </div>
      <div class="forge-detail__document">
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
        <section class="forge-panel-card forge-detail__current">
          <h2>{t('currentRevision')}</h2>
          <strong>{labels.version(artefact.revision)}</strong>
          {revisionMeta?.message && (
            <RevisionMessage message={revisionMeta.message} label={labels.fullMessage} />
          )}
          {revisionMeta && (
            <p class="forge-detail__meta">
              {time(config, revisionMeta.createdAt)} · {revisionMeta.author} · {fileCount}
            </p>
          )}
        </section>
        <details class="forge-detail__disclosure" open={params.has('revisions')}>
          <summary>{t('revisions')}</summary>
          <RevisionHistory
            {...settings}
            delegated={delegated}
            revisions={revisions.filter(({ number }) => number < artefact.revision)}
          />
          {revisionsNext}
        </details>
        <details class="forge-detail__disclosure" open={params.has('files')}>
          <summary>{t('files')}</summary>
          <RevisionFiles {...{ artefact, readBase, labels, t }} />
          {filesNext}
        </details>
        {artefact.access !== 'reader' && (
          <details class="forge-detail__disclosure" open={!!query}>
            <summary>{labels.settings}</summary>
            <div class="forge-detail__aside">
              {eligibleOwners && (
                <section class="forge-panel-card">
                  <h2>{audience.transfer}</h2>
                  <OwnerTransfer {...{ config, t, artefact, query, params, path }} owners={eligibleOwners} />
                </section>
              )}
              <TagSettings {...settings} />
              {artefact.access === 'manager' && <ManagerSettings {...settings} />}
            </div>
          </details>
        )}
      </div>
      <div class="forge-detail__overview">
        <EffectiveAudience {...settings} delegated={delegated} audience={grantable} />
        <section class="forge-panel-card">
          <h2>{labels.canonicalAddress}</h2>
          <p>{artefact.visibility === 'public' ? labels.canonicalPublic : labels.canonicalRestricted}</p>
          <CopyField value={artefact.url} labels={{ ...copy, copy: labels.copyAddress }} />
        </section>
        {(!delegated || artefact.access === 'manager') && (
          <ShareLinks {...settings} customKeys={customKeys} />
        )}
      </div>
    </div>
  )
}
