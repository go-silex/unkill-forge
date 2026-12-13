import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import type { CatalogueEntry } from '../../core/catalogue'
import { previewPrefix } from '../../core/gallery-previews'
import { time } from '../../dates'
import { Gallery, type GalleryView } from '../../gallery'
import { type AdminTranslate, messages } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { TagChips } from '../../tag-chips'
import { artefactLabels } from './artefact-labels'
import { catalogueScrollScript } from './catalogue-scroll'
import { AudienceBadges } from './page'

export function CatalogueResults({
  artefacts,
  previews,
  config,
  t,
  view,
  next,
  empty,
  firstUse,
  clear,
}: {
  artefacts: readonly CatalogueEntry[]
  previews: ReadonlySet<string>
  config: Config
  t: AdminTranslate
  view: GalleryView
  next: Child
  empty: string
  firstUse: boolean
  clear?: string
}) {
  const entries = artefacts.map((entry) => ({
    ...entry,
    href: `/artefacts/${entry.slug}`,
    preview: previews.has(entry.slug) ? `${previewPrefix}${entry.slug}` : undefined,
    updated: time(config, entry.updatedAt),
    badge: <AudienceBadges config={config} scope={entry.visibility} shared={entry.shared} t={t} />,
  }))
  return (
    <div data-catalogue-feed={view}>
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
              {entries.map(({ id, href, slug, title, preview, updated, badge, revision, tags }) => (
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
                  <td class="forge-catalogue-action">
                    <a href={roomPath(slug)} aria-label={`${t('catalogueRead')} — ${title}`}>
                      {t('catalogueRead')}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Gallery
            label={t('artefacts')}
            items={entries.map(({ id, href, slug, title, preview, updated, badge, revision, tags }) => ({
              artefactId: id,
              href,
              title,
              preview: preview ? slug : undefined,
              detail: (
                <>
                  <code class="forge-catalogue-slug">{slug}</code>
                  <span class="forge-catalogue-meta">
                    <span>
                      {updated} · v{revision}
                    </span>
                    {badge}
                  </span>
                  <a href={roomPath(slug)}>{artefactLabels(config).readingRoom}</a>
                  <TagChips tags={tags} />
                </>
              ),
            }))}
          />
        )}
      </div>
      {next}
      {next && <script>{raw(catalogueScrollScript)}</script>}
    </div>
  )
}
