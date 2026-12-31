import { Hono } from 'hono'
import { html, raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { brandMark } from '../../brand'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import { documentReaders } from '../../core/document-readers'
import { DocumentHead } from '../../head'
import { isDocumentNavigation } from '../../http'
import { adminMessages } from '../../i18n'
import inlineScripts from '../../reading-room/generated/inline-scripts.json'
import { guestPath, roomPath, roomSessionPath } from '../../reading-room/paths'
import { roomSessionMarker } from '../../reading-room/room-marker'
import { manageError } from '../access'
import { manageCsp } from '../origin'
import { sessionOperation } from './admin-browser'
import { artefactLabels } from './artefact-labels'
import { cataloguePath } from './catalogue-page'
import { CommentsPanel } from './comments-panel'
import { copyScript } from './copy'
import { FlashNotice } from './flash-notice'
import { NavIcon, type NavIconName } from './nav-icons'
import { AudienceBadges } from './page'
import { navigationFlash } from './page-navigation'
import { audienceWindow, presenterConsole } from './presenter'
import { presenterLabels } from './presenter-labels'
import { presenterNotes } from './presenter-notes'

export const roomPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const panelId = 'forge-room-panel'

// Narrow screens hide the label but keep it as the accessible name.
function ButtonContent({ icon, children }: { icon: NavIconName; children: Child }) {
  return (
    <>
      <NavIcon name={icon} class="forge-room__icon" />
      <span class="forge-room__label">{children}</span>
    </>
  )
}

// The one place beside the document. A link opens and closes it, so it needs no script.
function Panel(props: { title: string; open: boolean; close: string; closeLabel: string; children: Child }) {
  return (
    <aside
      class="forge-room__panel"
      id={panelId}
      aria-labelledby="forge-room-panel-title"
      hidden={!props.open}
    >
      <header class="forge-room__panel-head">
        <h2 id="forge-room-panel-title" tabindex={-1}>
          {props.title}
        </h2>
        <a class="forge-room__button" id="forge-room-panel-close" href={props.close}>
          {props.closeLabel}
        </a>
      </header>
      {props.children}
    </aside>
  )
}

roomPages.get(
  '/view/:slug',
  sessionOperation(async (c, session, t, run) => {
    const url = new URL(c.req.url)
    const slug = c.req.param('slug') ?? ''
    if (!artefactSlug.test(slug) || url.pathname !== roomPath(slug))
      return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const { config } = c.env
    const markers = url.searchParams.getAll(roomSessionMarker)
    if (markers.length !== 1 || markers[0] !== '1') {
      // Delegated, the round trip is the same for any slug and discloses nothing: the page it returns
      // to makes the one decision.
      if (config.authority.mode !== 'delegated')
        await run('manage.room', ({ actor }, { env }) => liveHead(env.DB, actor, slug, 'reader'))
      if (!isDocumentNavigation(c.req.raw))
        return manageError(config, 404, t('not_found'), { home: '/artefacts' })
      return c.redirect(`${config.readOrigin}${roomSessionPath(slug)}${url.search}`, 302)
    }

    const { actor, artefact, readers } = await run('manage.room', async ({ actor }, { env }) => {
      const artefact = await liveHead(env.DB, actor, slug, 'reader')
      return { actor, artefact, readers: await documentReaders(env.DB, actor, artefact.id) }
    })
    const mode = url.searchParams.get('mode')
    const scripts =
      mode === 'presenter'
        ? [inlineScripts.room.hash, inlineScripts.presenter.hash]
        : mode === 'audience'
          ? [inlineScripts.audience.hash]
          : [inlineScripts.room.hash, inlineScripts.panel.hash]
    c.header(
      'Content-Security-Policy',
      manageCsp(true, undefined, { readOrigin: config.readOrigin, scripts }),
    )
    if (mode === 'presenter') return presenterConsole(c, slug, actor)
    if (mode === 'audience') return audienceWindow(c, slug)
    const labels = artefactLabels(config)
    const presenter = presenterLabels(config)
    const notice = await navigationFlash(c, session, artefact.id, undefined, actor)
    const internal = (isDelegated(actor) ? actor.delegated : actor).affiliation === 'internal'
    const path = roomPath(slug)
    // The page itself holds the read session, so its panel links skip the round trip that confirms it.
    const closedPath = `${path}?${roomSessionMarker}=1`
    const commentsPath = `${closedPath}&panel=comments`
    const open = url.searchParams.get('panel') === 'comments'
    return c.html(
      html`<!doctype html>${(
        <html lang={config.locale} data-forge-scheme={config.scheme}>
          <DocumentHead config={config} title={`${artefact.title} · ${config.name}`} />
          <body>
            <div class="forge-room">
              <header class="forge-room__bar">
                <a class="forge-room__button" href="/" aria-label={labels.roomHome}>
                  <img class="forge-room__home" src={brandMark(config, 'favicon')} alt="" />
                </a>
                <a class="forge-room__button" id="forge-room-back" href={cataloguePath}>
                  <ButtonContent icon="back">{labels.roomBack}</ButtonContent>
                </a>
                <div class="forge-room__heading">
                  <h1 class="forge-room__title" title={artefact.title}>
                    {artefact.title}
                  </h1>
                  <span class="forge-room__access">
                    <AudienceBadges
                      config={config}
                      scope={readers.scope}
                      shared={readers.shared}
                      t={adminMessages(config.locale)}
                    />
                  </span>
                </div>
                <nav
                  class="forge-room__navigation"
                  id="forge-room-navigation"
                  aria-label={labels.readingRoom}
                  hidden
                >
                  <button type="button" class="forge-room__button" id="forge-room-previous" disabled>
                    <ButtonContent icon="back">{presenter.previous}</ButtonContent>
                  </button>
                  <span
                    id="forge-room-position"
                    data-template={presenter.slide}
                    data-unknown={presenter.unknown}
                  >
                    {presenter.unknown}
                  </span>
                  <button type="button" class="forge-room__button" id="forge-room-next" disabled>
                    <ButtonContent icon="next">{presenter.next}</ButtonContent>
                  </button>
                </nav>
                <noscript>
                  <a class="forge-room__button" href={`${config.readOrigin}/a/${slug}/`}>
                    {labels.roomDirect}
                  </a>
                </noscript>
                <a class="forge-room__button" id="forge-room-present" href={`${path}?mode=presenter`} hidden>
                  <ButtonContent icon="present">{presenter.present}</ButtonContent>
                </a>
                <a
                  class="forge-room__button"
                  id="forge-room-comment"
                  href={open ? closedPath : commentsPath}
                  aria-expanded={open ? 'true' : 'false'}
                  aria-controls={panelId}
                >
                  <ButtonContent icon="comment">{labels.roomComment}</ButtonContent>
                  <span data-count="comments-total" />
                </a>
                <a class="forge-room__button" href={`${cataloguePath}/${slug}#access`}>
                  <ButtonContent icon="short">{labels.roomShare}</ButtonContent>
                </a>
                <a class="forge-room__button" href={`${cataloguePath}/${slug}`}>
                  <ButtonContent icon="details">{labels.roomDetails}</ButtonContent>
                </a>
                <button type="button" class="forge-room__button" id="forge-room-fullscreen" hidden>
                  <ButtonContent icon="fullscreen">{labels.roomFullscreen}</ButtonContent>
                </button>
              </header>
              {notice && <FlashNotice notice={notice} config={config} />}
              <div class="forge-room__body">
                <main class="forge-room__document">
                  <div class="forge-room__loading">
                    <span
                      class="forge-room__status"
                      id="forge-room-status"
                      data-ready={labels.roomReady}
                      data-loading={labels.roomLoading}
                      data-unavailable={labels.roomUnavailable}
                      role="status"
                    />
                    <button type="button" class="forge-button" id="forge-room-retry" hidden>
                      {labels.roomRetry}
                    </button>
                  </div>
                  <iframe
                    class="forge-room__frame"
                    id="forge-room-guest"
                    src={`${config.readOrigin}${guestPath(slug)}`}
                    title={labels.readingRoom}
                  />
                </main>
                {/* Comments wait here unopened, so that opening them keeps the document where it is. */}
                <Panel title={labels.roomPanel} open={open} close={closedPath} closeLabel={labels.roomClose}>
                  <CommentsPanel
                    config={config}
                    slug={slug}
                    internal={internal}
                    outside={internal ? readers.outside : null}
                  />
                </Panel>
              </div>
            </div>
            {notice && <script>{raw(copyScript)}</script>}
            <script>{raw(inlineScripts.room.code)}</script>
          </body>
        </html>
      )}`,
    )
  }, true),
)

roomPages.get('/view/:slug/notes', presenterNotes)
