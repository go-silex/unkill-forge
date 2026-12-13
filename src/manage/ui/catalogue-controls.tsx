import type { Config } from '../../config'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import type { CatalogueAccess, CatalogueCounts, CatalogueSort } from '../../core/catalogue'
import { catalogueQueryLimit } from '../../core/catalogue-search'
import type { GalleryView } from '../../gallery'
import { type AdminTranslate, messages } from '../../i18n'
import { audienceLabel } from './artefact-labels'
import { catalogueViewPath } from './catalogue-view'

export function CatalogueControls({
  path,
  config,
  t,
  q,
  access,
  choices,
  counts,
  tag,
  sort,
  view,
  explicitView,
  viewReturn,
  shown,
}: {
  path: string
  config: Config
  t: AdminTranslate
  q: string
  access: CatalogueAccess | undefined
  choices: readonly CatalogueAccess[]
  counts: CatalogueCounts | null
  tag: string
  sort: CatalogueSort
  view: GalleryView
  explicitView: GalleryView | undefined
  viewReturn: string
  shown: number | undefined
}) {
  const labels = messages(config)
  const number = new Intl.NumberFormat(config.locale)
  return (
    <>
      <search>
        <form class="forge-action forge-catalogue-controls" action={path} method="get">
          <label class="forge-catalogue-controls__search">
            <span class="forge-sr-only">{labels.tray.search}</span>
            <input
              type="search"
              name="q"
              value={q}
              maxlength={catalogueQueryLimit}
              placeholder={t('catalogueSearchHint')}
              data-forge-search=""
            />
          </label>
          <label>
            {t('catalogueAccess')}
            <select name="visibility">
              {(['all', ...choices] as const).map((choice) => {
                const label = choice === 'all' ? t('catalogueAllAccess') : audienceLabel(config, t, choice)
                return (
                  <option value={choice === 'all' ? '' : choice} selected={choice === (access ?? 'all')}>
                    {counts ? `${label} (${number.format(counts[choice])})` : label}
                  </option>
                )
              })}
            </select>
          </label>
          <label>
            {t('tagFilter')}
            <input
              class="forge-tag-filter"
              type="text"
              name="tag"
              value={tag}
              maxlength={artefactTagMaxLength}
              pattern="[a-z0-9](?:[a-z0-9\-]{0,30}[a-z0-9])?"
              title={t('catalogueTagHint')}
              placeholder={t('catalogueAllTags')}
            />
          </label>
          <label>
            {t('catalogueSort')}
            <select name="sort">
              <option value="recent" selected={sort === 'recent'}>
                {t('catalogueRecent')}
              </option>
              <option value="title" selected={sort === 'title'}>
                {t('title')}
              </option>
            </select>
          </label>
          {explicitView && <input type="hidden" name="view" value={explicitView} />}
          <button class="forge-button forge-button--primary" type="submit">
            {t('catalogueApply')}
          </button>
        </form>
      </search>
      <div class="forge-catalogue-summary">
        {shown !== undefined && (
          <p aria-live="polite">
            {t('catalogueShown')} <span data-catalogue-count="">{number.format(shown)}</span>
          </p>
        )}
        <form
          class="forge-catalogue-views"
          action={catalogueViewPath}
          method="post"
          aria-label={labels.views.label}
        >
          <input type="hidden" name="return" value={viewReturn} />
          {(['list', 'grid'] as const).map((choice) => (
            <button type="submit" name="view" value={choice} aria-pressed={choice === view}>
              {labels.views[choice]}
            </button>
          ))}
        </form>
      </div>
    </>
  )
}
