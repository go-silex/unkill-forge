import { raw } from 'hono/html'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { audienceFilters } from '../../core/audience-level'
import { catalogueCounts, searchArtefacts } from '../../core/catalogue'
import { catalogueFacets, hidesGroup } from '../../core/catalogue-facets'
import { hasReadableFavourites } from '../../core/favourites'
import { managesFolder } from '../../core/folder-preview'
import { folderFamily, readableFolders } from '../../core/folders'
import type { BrowserSession } from '../../core/index'
import type { OperationContext } from '../../core/operation'
import { pagePreviews } from '../../core/page-previews'
import type { AdminTranslate } from '../../i18n'
import { CatalogueControls } from './catalogue-controls'
import { catalogueLabels } from './catalogue-labels'
import { CatalogueResults } from './catalogue-results'
import { catalogueScrollScript } from './catalogue-scroll'
import { catalogueView, isCatalogueView } from './catalogue-view'
import { folderPreviewLabels } from './folder-preview'
import { folderShareLabels } from './folder-share-labels'
import { FolderCards, folderHref, folderName, folderPreviewHref, folderShareHref } from './folders'
import { Notice, page, pageLink, type UiContext } from './page'

export const cataloguePath = '/artefacts'
const url = (params: URLSearchParams) => (params.size ? `${cataloguePath}?${params}` : cataloguePath)

// One catalogue page is one operation: its single actor decides every row, count, facet and the
// continuation digest.
export async function cataloguePage(
  c: UiContext,
  session: BrowserSession,
  operation: OperationContext,
  t: AdminTranslate,
  runtime: Runtime,
) {
  const { actor } = operation
  const { config } = c.env
  const { searchParams } = new URL(c.req.url)
  // Where internal access is required, the documents restricted before are for administrators to review, on
  // their own page.
  const choices = audienceFilters.filter((choice) => choice !== 'private' || !config.requireInternalAccess)
  const saved = searchParams.get('visibility')
  const { data: selected } = z.enum(choices).safeParse(saved)
  // The reading room and bookmarks keep addresses from before an upgrade or a new setting: a level no longer
  // offered stops filtering, and the cursor bound to it goes with it.
  const cursor = (selected || !saved ? searchParams.get('cursor') : null) ?? undefined
  const rawView = searchParams.get('view')
  const explicitView = isCatalogueView(rawView) ? rawView : undefined
  const view = catalogueView(c.req.raw, explicitView)
  const hiddenGroup = hidesGroup(actor, searchParams.get('group') || undefined)
  // `searchArtefacts` refuses any other value.
  const archived = searchParams.get('archived') === '1'
  const [
    {
      artefacts,
      query: q,
      tag,
      facets,
      group,
      folder,
      favourites,
      mine,
      sort,
      continued,
      nextCursor,
      changed,
    },
    counts,
    options,
    allFolders,
  ] = await Promise.all([
    searchArtefacts(runtime, actor, searchParams, selected, cursor, hiddenGroup),
    catalogueCounts(runtime, actor, archived),
    catalogueFacets(runtime, actor, { archived }),
    readableFolders(runtime, actor, archived),
  ])
  // The archive lists the folders it holds documents of; the one open keeps its name even when empty there.
  const folders = archived ? allFolders.filter(({ count, tag }) => count || tag === folder) : allFolders
  const searched = !!(q || selected || tag || facets.some((facet) => facet !== folder) || group)
  const narrowed = searched || archived
  const filtered = favourites || mine || narrowed
  const inFolder = folder !== undefined
  const cards = searched || favourites || mine || inFolder || continued || changed ? [] : folders
  // Every cover of the page comes from this decision, never from one lookup per image.
  const previews = await pagePreviews(runtime, session, operation, [
    ...artefacts,
    ...cards.flatMap(({ latest }) => latest ?? []),
  ])
  const covers = previews.slice(artefacts.length)
  const params = new URLSearchParams()
  if (sort === 'title' || searchParams.get('sort') === 'recent') params.set('sort', sort)
  const unfiltered = new URLSearchParams(params)
  if (folder) unfiltered.set('facet', folder)
  if (folder === null) {
    unfiltered.set('unfiled', '1')
    params.set('unfiled', '1')
  }
  if (explicitView) unfiltered.set('view', explicitView)
  if (q) params.set('q', q)
  if (selected) params.set('visibility', selected)
  if (tag) params.set('tag', tag)
  for (const facet of facets) params.append('facet', facet)
  if (group) params.set('group', group)
  if (archived) params.set('archived', '1')
  if (mine) params.set('mine', '1')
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
  const labels = catalogueLabels(config)
  const internal = (isDelegated(actor) ? actor.delegated : actor).affiliation === 'internal'
  let empty = ''
  if (!changed && !artefacts.length) {
    if (nextCursor) empty = t('noNewMatches')
    else if (continued) empty = t('noMoreResults')
    else if (
      favourites &&
      !mine &&
      ((!narrowed && !inFolder) || !(await hasReadableFavourites(runtime, actor)))
    )
      empty = labels.noFavourites
    else if (mine && !favourites && !narrowed && !inFolder) empty = labels.noMine
    else if (filtered) empty = t('noResults')
    else if (inFolder) empty = labels.emptyFolder
    else empty = t(internal ? 'catalogueEmpty' : 'catalogueNothingShared')
  }
  // A tag without a readable document gives the same title whether or not it exists.
  const open = inFolder ? folders.find(({ tag }) => tag === folder) : undefined
  // Sharing from a folder is for members; an external person never learns that it has a client group.
  const shared = internal && !archived && open?.count ? open.tag : null
  const previewed = shared && (await managesFolder(runtime, actor, shared))
  const list = mine ? 'mine' : favourites ? 'favourites' : undefined
  const title = open
    ? folderName(config, open)
    : folder === null
      ? labels.unfiled
      : inFolder
        ? labels.unavailableFolder
        : list
          ? labels[list]
          : archived
            ? labels.archived
            : t('artefacts')
  return page(
    c,
    session,
    title,
    <>
      <CatalogueControls
        path={cataloguePath}
        config={config}
        t={t}
        q={q}
        access={selected}
        choices={choices}
        counts={changed ? null : counts}
        tag={tag}
        favourites={favourites}
        mine={mine}
        archived={archived}
        ownable={internal || mine}
        facets={facets}
        folder={folder}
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
          folders={folders}
          before={
            cards.length > 0 && (
              <>
                <FolderCards
                  config={config}
                  title={folderFamily(config.catalogueFacets)?.label[config.locale] ?? ''}
                  folders={cards}
                  previews={cards.map(({ latest }) => latest && covers.shift())}
                />
                <h2>{sort === 'recent' ? labels.recentDocuments : t('artefacts')}</h2>
              </>
            )
          }
          config={config}
          t={t}
          view={view}
          next={nextCursor ? pageLink(url(nextParams), t('next')) : null}
          favouriteQuery={favouriteQuery}
          empty={empty}
          firstUse={internal && !filtered && !inFolder && !continued && counts?.all === 0}
          clear={filtered ? url(unfiltered) : undefined}
        />
      )}
      <script>{raw(catalogueScrollScript)}</script>
    </>,
    {
      actor,
      folders,
      scope: inFolder ? { folder } : list,
      actions: shared && (
        <>
          {previewed && (
            <a class="forge-button" href={folderPreviewHref(shared)}>
              {folderPreviewLabels(config).title}
            </a>
          )}
          <a class="forge-button" href={folderShareHref(shared)}>
            {folderShareLabels(config).title}
          </a>
        </>
      ),
      beforeTitle: inFolder && pageLink(folderHref({ archived }), labels.allFolders),
    },
  )
}
