import { raw } from 'hono/html'
import { z } from 'zod'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { catalogueCounts, searchArtefacts } from '../../core/catalogue'
import { catalogueFacets } from '../../core/catalogue-facets'
import { hasReadableFavourites } from '../../core/favourites'
import { galleryPreviewSlugs } from '../../core/gallery-previews'
import type { BrowserSession } from '../../core/index'
import type { OperationContext } from '../../core/operation'
import type { AdminTranslate } from '../../i18n'
import { CatalogueControls } from './catalogue-controls'
import { catalogueLabels } from './catalogue-labels'
import { CatalogueResults } from './catalogue-results'
import { catalogueScrollScript } from './catalogue-scroll'
import { catalogueView, isCatalogueView } from './catalogue-view'
import { Notice, page, pageLink, type UiContext } from './page'

export const cataloguePath = '/artefacts'
const access = z.enum(['private', 'internal', 'groups', 'shared', 'public'])
const url = (params: URLSearchParams) => (params.size ? `${cataloguePath}?${params}` : cataloguePath)
const noPreviews: ReadonlySet<string> = new Set()

// One catalogue page is one operation: its single actor decides every row, count, facet and the
// continuation digest.
export async function cataloguePage(
  c: UiContext,
  session: BrowserSession,
  operation: OperationContext,
  t: AdminTranslate,
) {
  const { actor } = operation
  const { config } = c.env
  const { searchParams } = new URL(c.req.url)
  const visibility = searchParams.get('visibility')
  const { data: selected, success } = access.safeParse(visibility)
  if (visibility && !success) throw new ArtefactError('invalid_input', 'Invalid catalogue access')
  const cursor = searchParams.get('cursor') ?? undefined
  const rawView = searchParams.get('view')
  const explicitView = isCatalogueView(rawView) ? rawView : undefined
  const view = catalogueView(c.req.raw, explicitView)
  // Delegated, the facets' group description also says whether the selected group selects anything.
  const selectedGroup = isDelegated(actor) ? searchParams.get('group') || undefined : undefined
  const facetsRequest = catalogueFacets(c.env, operation, selectedGroup)
  const hiddenGroup = selectedGroup !== undefined && !(await facetsRequest).selectable
  const [
    { artefacts, query: q, tag, facets, group, favourites, sort, continued, nextCursor, changed },
    counts,
    options,
  ] = await Promise.all([
    searchArtefacts(c.env, actor, searchParams, selected, cursor, hiddenGroup),
    catalogueCounts(c.env, actor),
    facetsRequest,
  ])
  // A preview is its own request; delegated mode serves none until previews are bound to the page's
  // operation (go-silex/unkill-forge#331), never one lookup per image.
  const previews =
    artefacts.length && !isDelegated(actor)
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
  if (favourites) params.set('favourites', '1')
  const viewParams = new URLSearchParams(params)
  if (!changed && continued && cursor) viewParams.set('cursor', cursor)
  // Pin the rendered view on continuation links, even if another tab changes the cookie.
  const nextParams = new URLSearchParams(params)
  nextParams.set('view', view)
  // A star leaves an ordinary page intact. Removing a favourite can empty its page.
  const favouriteQuery =
    !favourites && continued && cursor
      ? `${nextParams}&cursor=${encodeURIComponent(cursor)}`
      : nextParams.toString()
  if (nextCursor) nextParams.set('cursor', nextCursor)
  const narrowed = !!(q || selected || tag || facets.length || group)
  const filtered = favourites || narrowed
  const internal = (isDelegated(actor) ? actor.delegated : actor).affiliation === 'internal'
  let empty = ''
  if (!changed && !artefacts.length) {
    if (nextCursor) empty = t('noNewMatches')
    else if (continued) empty = t('noMoreResults')
    else if (favourites && (!narrowed || !(await hasReadableFavourites(c.env, actor))))
      empty = catalogueLabels(config).noFavourites
    else if (filtered) empty = t('noResults')
    else empty = t(internal ? 'catalogueEmpty' : 'catalogueNothingShared')
  }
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
        favourites={favourites}
        facets={facets}
        group={group}
        options={options}
        clear={filtered && (changed || artefacts.length) ? url(unfiltered) : undefined}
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
          favouriteQuery={favouriteQuery}
          empty={empty}
          firstUse={internal && !filtered && !continued && counts?.all === 0}
          clear={filtered ? url(unfiltered) : undefined}
        />
      )}
      <script>{raw(catalogueScrollScript)}</script>
    </>,
    { actor },
  )
}
