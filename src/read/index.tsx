import { AccessCard, CardLink } from '../access-card'
import { BrandBlock } from '../brand-block'
import type { Runtime } from '../config'
import { isArtefactTag } from '../core/artefact-tags'
import { canonicalRead, shareRead } from '../core/artefacts'
import { publicArtefacts } from '../core/catalogue'
import { galleryPreviewSlugs, previewPrefix } from '../core/gallery-previews'
import { galleryQueryLimit, gallerySearch } from '../core/gallery-search'
import { readBoundSession } from '../core/handoffs'
import { artefactPath, publicHome, sharePath } from '../core/read-path'
import { socialCover, socialPrefix } from '../core/social-covers'
import { time } from '../dates'
import { Gallery, GalleryViews, galleryView } from '../gallery'
import { DocumentHead } from '../head'
import { isDocumentNavigation, readCookie } from '../http'
import { messages } from '../i18n'
import { LanguageSwitch } from '../language-switch'
import { framedSlug, guestPrefix, roomSessionPrefix } from '../reading-room/paths'
import { TagChips } from '../tag-chips'
import { serveFile } from './file'
import { guest } from './guest'
import { completeHandoff, handoffCallback, readSessionCookie, startHandoff } from './handoff'
import { readHeaders, readRedirect as redirect } from './headers'
import { openProtected, pinnedRead } from './opening'
import { announceRevision, recordDocument } from './opening-cookies'
import { documentResponse, handoffStatus, notFound, statusPage } from './pages'
import { requestKind } from './request-kind'
import { countShareVisit } from './share-visits'
import { socialCard } from './social-card'

const homeViewPaths = { path: '/', emptyPath: publicHome }

async function home(runtime: Runtime, url: URL, head: boolean, ctx: ExecutionContext) {
  const { config } = runtime
  const { name, publicIndex, brand } = config
  const t = messages(config)
  const signIn = new URL('/artefacts', config.manageOrigin).href
  if (!publicIndex) {
    return documentResponse(
      config,
      <AccessCard
        config={config}
        variant="landing"
        title={name}
        lead={brand.landingText}
        languageReturn={publicHome}
        actions={
          <CardLink href={signIn} primary>
            {t.signIn}
          </CardLink>
        }
      />,
      head,
    )
  }
  const params = url.searchParams
  const { query: q, matches: matchesQuery } = gallerySearch(params.get('q') ?? '')
  const view = galleryView(params.get('view'))
  const entries = await publicArtefacts(runtime, ctx)
  const requestedTag = params.get('tag') ?? ''
  const tag = isArtefactTag(requestedTag) ? requestedTag : ''
  const publicTags = new Set<string>()
  for (const entry of entries) for (const value of entry.tags) publicTags.add(value)
  // Keep preview discovery on the same bounded set (and SQL path) for both indexed views and search.
  const previews = await galleryPreviewSlugs(
    runtime,
    entries.map(({ slug }) => slug),
    'public',
  )
  const filtered = Boolean(q || tag)
  const matches = filtered
    ? entries.filter((entry) => (!tag || entry.tags.includes(tag)) && matchesQuery(entry))
    : entries
  const lead =
    config.publicGalleryLayout === 'featured' &&
    view === 'grid' &&
    matches.length > 1 &&
    previews.has(matches[0].slug)
      ? matches[0]
      : undefined
  const viewParams = new URLSearchParams(q ? { q } : undefined)
  if (tag) viewParams.set('tag', tag)
  const clear = view === 'list' ? '/?view=list' : publicHome
  const languageQuery = viewParams.toString()
  if (tag && !publicTags.has(tag)) viewParams.delete('tag')
  const languageReturn = languageQuery ? `/?${languageQuery}${view === 'list' ? '&view=list' : ''}` : clear
  return documentResponse(
    config,
    <html lang={config.locale}>
      <DocumentHead config={config} title={name} />
      <body>
        <div class="forge-panel forge-panel--landing forge-panel--gallery">
          <header class="forge-panel__header">
            <BrandBlock config={config} />
            <LanguageSwitch locale={config.locale} returnPath={languageReturn} />
            <CardLink href={signIn} primary>
              {t.signIn}
            </CardLink>
          </header>
          <main class="forge-panel__body">
            <div class="forge-public-intro">
              <h1 class="forge-title">{t.read.landingLead}</h1>
              {brand.landingText && <p class="forge-lead">{brand.landingText}</p>}
            </div>
            <div class="forge-toolbar">
              <search class="forge-public-search">
                <form action="/" method="get">
                  <label class="forge-sr-only" for="public-query">
                    {t.read.searchLabel}
                  </label>
                  <input
                    id="public-query"
                    name="q"
                    type="search"
                    value={q}
                    maxlength={galleryQueryLimit}
                    placeholder={t.read.searchLabel}
                  />
                  {publicTags.size > 0 && (
                    <select class="forge-tag-filter" name="tag" aria-label={t.read.tagFilter}>
                      <option value="">{t.read.allTags}</option>
                      {[...publicTags].sort().map((option) => (
                        <option key={option} value={option} selected={tag === option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  )}
                  {view === 'list' && <input name="view" type="hidden" value={view} />}
                  <button class="forge-button" type="submit">
                    {t.read.search}
                  </button>
                  {filtered && (
                    <a class="forge-button" href={clear}>
                      {t.read.clear}
                    </a>
                  )}
                </form>
              </search>
              <p class="forge-public-count">
                {t.read.documents(entries.length, filtered ? matches.length : undefined)}
              </p>
              <GalleryViews {...homeViewPaths} params={viewParams} view={view} labels={t.views} />
            </div>
            {entries.length === 0 ? (
              <p class="forge-empty">{t.read.noArtefacts}</p>
            ) : matches.length === 0 ? (
              <p class="forge-empty">
                {t.read.noMatches} <a href={clear}>{t.read.clear}</a>
              </p>
            ) : (
              <Gallery
                label={t.artefacts}
                view={view}
                linkRel="noreferrer"
                items={matches.map(({ url, title, slug, updatedAt, tags }) => ({
                  href: url,
                  title,
                  preview: previews.has(slug) ? `${previewPrefix}${slug}` : undefined,
                  detail: tags.length > 0 ? <TagChips tags={tags} /> : undefined,
                  meta: (
                    <>
                      {time(config, updatedAt)}
                      {slug === lead?.slug && <span class="forge-gallery__read">{t.read.readDocument}</span>}
                    </>
                  ),
                }))}
              />
            )}
          </main>
          <footer class="forge-public-footer">
            <span>{name}</span>
            <a href={signIn}>{t.signIn}</a>
          </footer>
        </div>
      </body>
    </html>,
    head,
  )
}

export async function read(
  request: Request,
  url: URL,
  runtime: Runtime,
  ctx: ExecutionContext,
): Promise<Response> {
  const head = request.method === 'HEAD'
  const { config } = runtime
  const common = messages(config)
  try {
    if (url.pathname === handoffCallback) {
      if (request.method === 'POST') return await completeHandoff(request, runtime)
      return handoffStatus(config, common.notFound, 404, head)
    }
    if (request.method !== 'GET' && !head) return notFound(config)
    if (url.pathname.startsWith(socialPrefix)) {
      const cover = await socialCover(runtime, url.pathname, head)
      if (!cover) return notFound(config, head)
      const headers = readHeaders()
      headers.set('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'")
      headers.set('Content-Type', cover.type)
      headers.set('Content-Length', String(cover.size))
      return new Response(cover.body, { headers })
    }
    if (config.authority.mode === 'delegated') {
      const opened = await pinnedRead(request, url, runtime)
      if (opened) return opened
    }
    let decision: Awaited<ReturnType<typeof canonicalRead> | ReturnType<typeof shareRead>> | undefined
    if (url.pathname.startsWith('/s/')) {
      const target = sharePath(url.pathname)
      if (!target) return notFound(config, head)
      decision = await shareRead(runtime, target.slug, target.key, target.path, url.pathname, ctx)
    } else {
      const target = artefactPath(url.pathname)
      if (target) {
        if (target.path === undefined) return redirect(`${url.pathname}/${url.search}`, 301)
        decision = await canonicalRead(runtime, target.slug, target.path, url.pathname, () =>
          readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now()),
        )
      }
    }
    if (decision === undefined && url.pathname.startsWith(guestPrefix))
      return await guest(request, url.pathname, runtime, head)
    if (decision === undefined && url.pathname.startsWith(roomSessionPrefix)) {
      if (!framedSlug(url.pathname, roomSessionPrefix) || !isDocumentNavigation(request))
        return notFound(config, head)
      return await startHandoff(request, url, runtime)
    }
    switch (decision?.kind) {
      case 'protected':
        return await openProtected(request, url, runtime, decision)
      case 'serve': {
        const isPublic = 'public' in decision && decision.public === true
        const shareId = 'shareId' in decision ? decision.shareId : undefined
        const prefix =
          (isPublic || shareId !== undefined) && /^text\/html\s*(?:;|$)/i.test(decision.file.type)
            ? await socialCard(url, runtime, decision)
            : undefined
        const served = await serveFile(
          request,
          runtime.env.BLOBS,
          decision.file,
          isPublic,
          config.allowIndexing,
          prefix,
        )
        recordDocument(request, served, config, isPublic)
        if (config.authority.mode === 'delegated' && requestKind(request) === 'navigation')
          announceRevision(served, decision.revision)
        if (shareId !== undefined)
          countShareVisit(runtime, ctx, shareId, request, served, prefix !== undefined)
        return served
      }
      case 'slash':
        return redirect(`${url.pathname}/${url.search}`, 301)
      case 'redirect':
        return redirect(`${decision.location}${url.search}`)
      case 'entry':
        return redirect(`${url.pathname}${decision.path}${url.search}`)
      case 'sign-in':
      case 'revalidate':
        if (isDocumentNavigation(request)) return await startHandoff(request, url, runtime)
        return new Response(null, { status: 401, headers: readHeaders() })
      case 'pending':
        return documentResponse(
          config,
          <AccessCard
            config={config}
            variant="pending"
            title={common.pending}
            lead={common.legacy.approvalRequired}
            note={common.access.pendingNote}
            languageReturn={url.pathname + url.search}
            actions={
              <CardLink href={config.manageOrigin} primary>
                {common.access.account}
              </CardLink>
            }
          />,
          head,
        )
      case 'not-found':
        return notFound(config, head)
    }
    if (url.pathname === '/') return await home(runtime, url, head, ctx)
    return notFound(config, head)
  } catch (error) {
    console.error('Forge read failed', error instanceof Error ? error.name : 'unknown')
    if (url.pathname === handoffCallback && request.method === 'POST')
      return handoffStatus(config, common.unavailable, 503)
    return statusPage(config, common.unavailable, 503, head)
  }
}
