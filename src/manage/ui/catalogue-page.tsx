import { raw } from 'hono/html'
import { z } from 'zod'
import { catalogueCounts, searchArtefacts } from '../../core/catalogue'
import { catalogueFacets } from '../../core/catalogue-facets'
import { galleryPreviewSlugs } from '../../core/gallery-previews'
import type { BrowserSession, Member } from '../../core/index'
import type { AdminTranslate } from '../../i18n'
import { manageError } from '../access'
import { CatalogueControls } from './catalogue-controls'
import { CatalogueResults } from './catalogue-results'
import { catalogueScrollScript } from './catalogue-scroll'
import { catalogueView, isCatalogueView } from './catalogue-view'
import { Notice, page, pageLink, type UiContext } from './page'

export const cataloguePath = '/artefacts'
const access = z.enum(['private', 'internal', 'groups', 'shared', 'public'])
const url = (params: URLSearchParams) => (params.size ? `${cataloguePath}?${params}` : cataloguePath)
const noPreviews: ReadonlySet<string> = new Set()

export async function cataloguePage(c: UiContext, session: BrowserSession, actor: Member, t: AdminTranslate) {
  const { config } = c.env
  const { searchParams } = new URL(c.req.url)
  const visibility = searchParams.get('visibility')
  const { data: selected, success } = access.safeParse(visibility)
  if (visibility && !success) return manageError(config, 400, t('malformed'), { home: cataloguePath })
  const cursor = searchParams.get('cursor') ?? undefined
  const rawView = searchParams.get('view')
  const explicitView = isCatalogueView(rawView) ? rawView : undefined
  const view = catalogueView(c.req.raw, explicitView)
  const [{ artefacts, query: q, tag, facets, group, sort, continued, nextCursor, changed }, counts, options] =
    await Promise.all([
      searchArtefacts(c.env, actor, searchParams, selected, cursor),
      catalogueCounts(c.env, actor),
      catalogueFacets(c.env, actor),
    ])
  const previews = artefacts.length
    ? await galleryPreviewSlugs(
        c.env,
        artefacts.map(({ slug }) => slug),
        actor,
      )
    : noPreviews
  const params = new URLSearchParams()
  if (sort === 'title' || searchParams.get('sort') === 'recent') params.set('sort', sort)
  const unfiltered = new URLSearchParams(params)
  if (explicitView) unfiltered.set('view', explicitView)
  if (q) params.set('q', q)
  if (selected) params.set('visibility', selected)
  if (tag) params.set('tag', tag)
  for (const facet of facets) params.append('facet', facet)
  if (group) params.set('group', group)
  const viewParams = new URLSearchParams(params)
  if (!changed && continued && cursor) viewParams.set('cursor', cursor)
  // Pin the rendered view on continuation links, even if another tab changes the cookie.
  const nextParams = new URLSearchParams(params)
  nextParams.set('view', view)
  if (nextCursor) nextParams.set('cursor', nextCursor)
  const filtered = !!(q || selected || tag || facets.length || group)
  const internal = actor.affiliation === 'internal'
  const empty = nextCursor
    ? 'noNewMatches'
    : filtered
      ? 'noResults'
      : continued
        ? 'noMoreResults'
        : internal
          ? 'catalogueEmpty'
          : 'catalogueNothingShared'
  return page(
    c,
    session,
    t('artefacts'),
    <>
      <CatalogueControls
        path={cataloguePath}
        config={config}
        t={t}
        q={q}
        access={selected}
        choices={access.options}
        counts={changed ? null : counts}
        tag={tag}
        facets={facets}
        group={group}
        options={options}
        clear={
          filtered && config.catalogueFacets.length && (changed || artefacts.length)
            ? url(unfiltered)
            : undefined
        }
        sort={sort}
        view={view}
        explicitView={explicitView}
        viewReturn={url(viewParams)}
        shown={changed ? undefined : artefacts.length}
      />
      {changed ? (
        <div data-catalogue-panel={view}>
          <Notice config={config} tone="info">
            <p>{t('catalogueChanged')}</p>
            <a class="forge-button" href={url(nextParams)}>
              {t('catalogueRestart')}
            </a>
          </Notice>
        </div>
      ) : (
        <CatalogueResults
          artefacts={artefacts}
          previews={previews}
          config={config}
          t={t}
          view={view}
          next={nextCursor ? pageLink(url(nextParams), t('next')) : null}
          empty={t(empty)}
          firstUse={empty === 'catalogueEmpty' && counts?.all === 0}
          clear={filtered ? url(unfiltered) : undefined}
        />
      )}
      <script>{raw(catalogueScrollScript)}</script>
    </>,
  )
}
