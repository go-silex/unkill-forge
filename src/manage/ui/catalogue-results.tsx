import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import type { CatalogueEntry } from '../../core/catalogue'
import { time } from '../../dates'
import { Gallery, type GalleryView } from '../../gallery'
import { type AdminTranslate, messages } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { TagChips } from '../../tag-chips'
import { artefactLabels } from './artefact-labels'
import { catalogueLabels } from './catalogue-labels'
import { roomPanelPath } from './document-place'
import { AudienceBadges } from './page'

export function CatalogueResults({
  artefacts,
  previews,
  before,
  config,
  t,
  view,
  next,
  favouriteQuery,
  empty,
  firstUse,
  clear,
}: {
  artefacts: readonly CatalogueEntry[]
  // The cover of each document, in the same order.
  previews: readonly (string | undefined)[]
  before?: Child
  config: Config
  t: AdminTranslate
  view: GalleryView
  next: Child
  favouriteQuery: string
  empty: string
  firstUse: boolean
  clear?: string
}) {
  const labels = catalogueLabels(config)
  const { roomShare, roomDetails } = artefactLabels(config)
  const panels = [
    ['share', roomShare],
    ['details', roomDetails],
  ] as const
  const entries = artefacts.map((entry, index) => ({
    ...entry,
    href: roomPath(entry.slug),
    preview: previews[index],
    updated: time(config, entry.updatedAt),
    badge: <AudienceBadges config={config} scope={entry.visibility} shared={entry.shared} t={t} />,
    actions: (
      <div class="forge-catalogue-actions">
        <button
          class="forge-favourite"
          id={`favourite-${entry.id}`}
          form="forge-favourite-form"
          type="submit"
          name={entry.favourite ? 'remove' : 'save'}
          value={entry.id}
          title={entry.favourite ? labels.remove : labels.save}
          aria-label={`${entry.favourite ? labels.remove : labels.save} — ${entry.title}`}
          aria-pressed={entry.favourite ? 'true' : 'false'}
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
            <path
              d="M12 2.5 15 9l7 .8-5.2 4.9 1.4 6.8L12 18l-6.2 3.5 1.4-6.8L2 9.8 9 9Z"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linejoin="round"
              fill={entry.favourite ? 'currentColor' : 'none'}
            />
          </svg>
        </button>
        {panels.map(([panel, label]) => (
          <a href={roomPanelPath(entry.slug, panel)} aria-label={`${label} — ${entry.title}`}>
            {label}
          </a>
        ))}
      </div>
    ),
  }))
  return (
    <div data-catalogue-panel={view} data-catalogue-feed={view}>
      {before}
      <form hidden id="forge-favourite-form" method="post" action="/artefacts">
        <input type="hidden" name="query" value={favouriteQuery} />
      </form>
      <div data-catalogue-results="" tabindex={-1}>
        {!entries.length ? (
          <p class="forge-empty">
            {empty}
            {firstUse && (
              <>
                {' '}
                <a href="/connect">{messages(config).connect}</a>
              </>
            )}
            {clear !== undefined && (
              <>
                {' '}
                <a href={clear}>{t('catalogueClear')}</a>
              </>
            )}
          </p>
        ) : view === 'list' ? (
          <table class="forge-table forge-catalogue-table">
            <thead>
              <tr>
                <th scope="col">{t('title')}</th>
                <th scope="col">{t('catalogueAccess')}</th>
                <th scope="col" class="forge-catalogue-extra">
                  {t('revision')}
                </th>
                <th scope="col" class="forge-catalogue-extra">
                  {t('updated')}
                </th>
                <th scope="col">{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ id, href, slug, title, preview, updated, badge, revision, tags, actions }) => (
                <tr data-artefact-id={id}>
                  <td class="forge-catalogue-name">
                    <div class="forge-catalogue-identity">
                      <span class="forge-catalogue-cover" aria-hidden="true">
                        {preview && <img src={preview} alt="" loading="lazy" />}
                      </span>
                      <div class="forge-catalogue-text">
                        <a class="forge-catalogue-title" href={href}>
                          <span>{title}</span>
                        </a>
                        <div class="forge-catalogue-secondary">
                          <span>{slug}</span>
                          <TagChips tags={tags} />
                        </div>
                      </div>
                    </div>
                  </td>
                  <td class="forge-catalogue-access">{badge}</td>
                  <td class="forge-catalogue-extra">v{revision}</td>
                  <td class="forge-catalogue-extra">{updated}</td>
                  <td class="forge-catalogue-action">{actions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Gallery
            label={t('artefacts')}
            items={entries.map(
              ({ id, href, slug, title, preview, updated, badge, revision, tags, actions }) => ({
                artefactId: id,
                href,
                title,
                preview,
                detail: (
                  <>
                    <code class="forge-catalogue-slug">{slug}</code>
                    <span class="forge-catalogue-meta">
                      <span>
                        {updated} · v{revision}
                      </span>
                      {badge}
                    </span>
                    {actions}
                    <TagChips tags={tags} />
                  </>
                ),
              }),
            )}
          />
        )}
      </div>
      {next}
    </div>
  )
}
