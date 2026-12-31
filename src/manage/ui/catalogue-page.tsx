import { raw } from 'hono/html'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { catalogueCounts, searchArtefacts } from '../../core/catalogue'
import { catalogueFacets, hidesGroup } from '../../core/catalogue-facets'
import { hasReadableFavourites } from '../../core/favourites'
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
import { FolderCards, folderName } from './folders'
import { Notice, page, pageLink, type UiContext } from './page'

export const cataloguePath = '/artefacts'
const access = z.enum(['private', 'internal', 'groups', 'shared', 'public'])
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
  // No delegated document stores an internal level, so nothing is ever `internal`. Where a level is
  // required, the documents restricted before are for administrators to review, on their own page.
  const absent = isDelegated(actor) ? 'internal' : config.requireInternalAccess ? 'private' : undefined
  const choices = access.options.filter((choice) => choice !== absent)
  // An address saved before a level was required still opens the catalogue, without that filter
  // or the cursor bound to it.
  const saved = searchParams.get('visibility')
  const retired = config.requireInternalAccess && saved === 'private'
  const visibility = retired ? null : saved
  const { data: selected, success } = z.enum(choices).safeParse(visibility)
  if (visibility && !success) throw new ArtefactError('invalid_input', 'Invalid catalogue access')
  const cursor = (!retired && searchParams.get('cursor')) || undefined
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
    folders,
  ] = await Promise.all([
    searchArtefacts(runtime, actor, searchParams, selected, cursor, hiddenGroup),
    catalogueCounts(runtime, actor, archived),
    catalogueFacets(runtime, actor, { archived }),
    readableFolders(runtime, actor, archived),
  ])
  const searched = !!(q || selected || tag || facets.some((facet) => facet !== folder) || group)
  const narrowed = searched || archived
  const filtered = favourites || mine || narrowed
  const inFolder = folder !== undefined
  const cards = searched || favourites || mine || inFolder || continued || changed ? [] : folders
  // Every cover of the page comes from this decision, never from one lookup per image.
  const previews = await pagePreviews(runtime, session, operation, [
    ...artefacts,
    ...cards.map(({ latest }) => latest),
  ])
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
          before={
            cards.length > 0 && (
              <>
                <FolderCards
                  config={config}
                  title={folderFamily(config.catalogueFacets)?.label[config.locale] ?? ''}
                  folders={cards}
                  previews={previews.slice(artefacts.length)}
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
      beforeTitle: inFolder && pageLink(cataloguePath, labels.allFolders),
    },
  )
}
