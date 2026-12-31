import type { Config } from '../../config'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import type { CatalogueAccess, CatalogueCounts, CatalogueSort } from '../../core/catalogue'
import type { CatalogueFacets } from '../../core/catalogue-facets'
import { catalogueQueryLimit } from '../../core/catalogue-search'
import type { GalleryView } from '../../gallery'
import { type AdminTranslate, messages } from '../../i18n'
import { audienceLabel } from './artefact-labels'
import { catalogueLabels } from './catalogue-labels'
import { catalogueViewPath } from './catalogue-view'
import { groupKindLabel } from './group-labels'

export function CatalogueControls({
  path,
  config,
  t,
  q,
  favourites,
  mine,
  archived,
  ownable,
  access,
  choices,
  counts,
  tag,
  facets,
  folder,
  group,
  options,
  clear,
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
  favourites: boolean
  mine: boolean
  archived: boolean
  // Only internal members own documents.
  ownable: boolean
  access: CatalogueAccess | undefined
  choices: readonly CatalogueAccess[]
  counts: CatalogueCounts | null
  tag: string
  facets: string[]
  // The open folder, kept by every filter: only a link leaves it.
  folder: string | null | undefined
  group: string
  options: CatalogueFacets
  clear: string | undefined
  sort: CatalogueSort
  view: GalleryView
  explicitView: GalleryView | undefined
  viewReturn: string
  shown: number | undefined
}) {
  const labels = messages(config)
  const number = new Intl.NumberFormat(config.locale)
  const groupNames = options.groups.length ? Map.groupBy(options.groups, (group) => group.name) : undefined
  const controlLabels = catalogueLabels(config)
  const families = config.catalogueFacets.length > 0
  const activeFilters = [
    archived && controlLabels.archived,
    access && audienceLabel(config, t, access),
    tag && `${t('tagFilter')}: ${tag}`,
    ...options.families.flatMap((family) => {
      const selected = facets.find((facet) => facet.startsWith(family.prefix))
      return selected ? [`${family.label}: ${selected.slice(family.prefix.length)}`] : []
    }),
    group &&
      `${labels.groups.title}: ${options.groups.find(({ slug }) => slug === group)?.name ?? labels.groups.unavailableFilter}`,
  ].filter(Boolean)
  return (
    <>
      <search>
        <form
          class={`forge-action forge-catalogue-controls${families ? ' forge-catalogue-controls--facets' : ''}`}
          action={path}
          method="get"
        >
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
          <div class="forge-catalogue-scopes">
            {ownable && (
              <label>
                <input type="checkbox" name="mine" value="1" checked={mine} />
                {controlLabels.mine}
              </label>
            )}
            <label>
              <input type="checkbox" name="favourites" value="1" checked={favourites} />
              {controlLabels.favourites}
            </label>
          </div>
          {explicitView && <input type="hidden" name="view" value={explicitView} />}
          {folder && <input type="hidden" name="facet" value={folder} />}
          {folder === null && <input type="hidden" name="unfiled" value="1" />}
          <button class="forge-button forge-button--primary" type="submit">
            {t('catalogueApply')}
          </button>
          <details class="forge-catalogue-filters">
            <summary>
              {controlLabels.filters}
              {activeFilters.length ? `: ${activeFilters.join(' · ')}` : ''}
            </summary>
            <div class="forge-catalogue-filters__fields">
              <label>
                {controlLabels.state}
                <select name="archived">
                  <option value="">{controlLabels.active}</option>
                  <option value="1" selected={archived}>
                    {controlLabels.archived}
                  </option>
                </select>
              </label>
              <label>
                {t('catalogueAccess')}
                <select name="visibility">
                  {(['all', ...choices] as const).map((choice) => {
                    const label =
                      choice === 'all' ? t('catalogueAllAccess') : audienceLabel(config, t, choice)
                    return (
                      <option value={choice === 'all' ? '' : choice} selected={choice === (access ?? 'all')}>
                        {counts ? `${label} (${number.format(counts[choice])})` : label}
                      </option>
                    )
                  })}
                </select>
              </label>
              {!families ? (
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
                    aria-describedby="catalogue-tag-error"
                    placeholder={t('catalogueAllTags')}
                  />
                </label>
              ) : tag ? (
                <label>
                  {t('tagFilter')}
                  <select name="tag" class="forge-tag-filter">
                    <option value="">{t('catalogueAllTags')}</option>
                    <option value={tag} selected>
                      {tag}
                    </option>
                  </select>
                </label>
              ) : null}
              {options.families.map((family) => {
                const selected = facets.find((facet) => facet.startsWith(family.prefix)) ?? ''
                const unavailable = selected && !family.values.some(({ tag: value }) => value === selected)
                return (
                  <label>
                    {family.label}
                    <select class="forge-tag-filter" name="facet">
                      <option value="" selected={!selected}>
                        {t('catalogueAllTags')}
                      </option>
                      {unavailable && (
                        <option value={selected} selected>
                          {labels.groups.unavailableFilter}
                        </option>
                      )}
                      {family.values.map(({ tag: value, count }) => (
                        <option value={value} selected={value === selected}>
                          {value.slice(family.prefix.length)}
                          {counts ? ` (${number.format(count)})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              })}
              {(!!options.groups.length || !!group) && (
                <label>
                  {labels.groups.title}
                  <select name="group">
                    <option value="" selected={!group}>
                      {labels.groups.all}
                    </option>
                    {group && !options.groups.some(({ slug }) => slug === group) && (
                      <option value={group} selected>
                        {labels.groups.unavailableFilter}
                      </option>
                    )}
                    {Array.from(
                      Map.groupBy(options.groups, ({ kind }) => kind),
                      ([kind, groups]) => (
                        <optgroup label={groupKindLabel(config, kind)}>
                          {groups.map(({ slug, name, count }) => (
                            <option value={slug} selected={slug === group} title={slug}>
                              {name}
                              {groupNames?.get(name)?.length === 1 ? '' : ` (${slug})`}
                              {counts && count !== undefined ? ` (${number.format(count)})` : ''}
                            </option>
                          ))}
                        </optgroup>
                      ),
                    )}
                  </select>
                </label>
              )}
            </div>
          </details>
          {!families && (
            <span id="catalogue-tag-error" role="alert">
              {t('catalogueTagHint')}
            </span>
          )}
          <div class="forge-catalogue-summary">
            {clear && <a href={clear}>{t('catalogueClear')}</a>}
            {shown !== undefined && (
              <p aria-live="polite">
                {t('catalogueShown')} <span data-catalogue-count="">{number.format(shown)}</span>
              </p>
            )}
            <div class="forge-catalogue-display">
              <label>
                <span class="forge-sr-only">{t('catalogueSort')}</span>
                <select name="sort">
                  <option value="recent" selected={sort === 'recent'}>
                    {t('catalogueRecent')}
                  </option>
                  <option value="title" selected={sort === 'title'}>
                    {t('title')}
                  </option>
                </select>
              </label>
              {/* Beside the sort, but another form: the view is remembered, not searched. */}
              <fieldset class="forge-catalogue-views">
                <legend class="forge-sr-only">{labels.views.label}</legend>
                {(['grid', 'list'] as const).map((choice) => (
                  <button
                    type="submit"
                    form="forge-catalogue-view"
                    name="view"
                    value={choice}
                    aria-pressed={choice === view}
                  >
                    {labels.views[choice]}
                  </button>
                ))}
              </fieldset>
            </div>
          </div>
        </form>
      </search>
      <form hidden id="forge-catalogue-view" action={catalogueViewPath} method="post">
        <input type="hidden" name="return" value={viewReturn} />
      </form>
    </>
  )
}
