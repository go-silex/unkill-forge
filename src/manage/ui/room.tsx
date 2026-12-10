import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Runtime } from '../../config'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import { isDocumentNavigation } from '../../http'
import { audienceScriptSource } from '../../reading-room/audience-script'
import { commentsPanelScriptSource } from '../../reading-room/panel-script'
import { guestPath, roomPath, roomSessionMarker, roomSessionPath } from '../../reading-room/paths'
import { presenterScriptSource } from '../../reading-room/presenter-script'
import { roomScript, roomScriptSource } from '../../reading-room/room-script'
import { manageError } from '../access'
import { manageCsp } from '../origin'
import { artefactBrowser } from './admin-pages'
import { artefactLabels } from './artefact-labels'
import { CommentsPanel } from './comments-panel'
import { page } from './page'
import { audienceWindow, presenterConsole } from './presenter'
import { presenterLabels } from './presenter-labels'
import { presenterNotes } from './presenter-notes'

export const roomPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

roomPages.get(
  '/view/:slug',
  artefactBrowser(async (c, session, actor, t) => {
    const url = new URL(c.req.url)
    const slug = c.req.param('slug') ?? ''
    if (!artefactSlug.test(slug) || url.pathname !== roomPath(slug))
      return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const artefact = await liveHead(c.env.env.DB, actor, slug, 'reader')

    const markers = url.searchParams.getAll(roomSessionMarker)
    if (markers.length !== 1 || markers[0] !== '1') {
      if (!isDocumentNavigation(c.req.raw))
        return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
      return c.redirect(`${c.env.config.readOrigin}${roomSessionPath(slug)}${url.search}`, 302)
    }

    const { config } = c.env
    const mode = url.searchParams.get('mode')
    const scripts =
      mode === 'presenter'
        ? [roomScriptSource, presenterScriptSource]
        : mode === 'audience'
          ? [audienceScriptSource]
          : [roomScriptSource, commentsPanelScriptSource]
    c.header(
      'Content-Security-Policy',
      manageCsp(true, undefined, { readOrigin: config.readOrigin, scripts }),
    )
    if (mode === 'presenter') return presenterConsole(c, slug, actor)
    if (mode === 'audience') return audienceWindow(c, slug)
    const labels = artefactLabels(config)
    const presenter = presenterLabels(config)
    return page(
      c,
      session,
      artefact.title,
      <div class="forge-room">
        <div class="forge-room__document">
          <span
            class="forge-room__status"
            id="forge-room-status"
            data-ready={labels.roomReady}
            data-loading={labels.roomLoading}
            data-unavailable={labels.roomUnavailable}
            role="status"
          >
            {labels.roomLoading}
          </span>
          <button type="button" class="forge-button" id="forge-room-retry" hidden>
            {labels.roomRetry}
          </button>
          <a class="forge-room__comments-link" id="forge-room-comments-link" href="#forge-comments">
            {labels.roomPanel} (<span data-count="comments-total">0</span>)
          </a>
          <iframe
            class="forge-room__frame"
            id="forge-room-guest"
            src={`${config.readOrigin}${guestPath(slug)}`}
            title={labels.readingRoom}
          />
          <nav
            class="forge-room__navigation"
            id="forge-room-navigation"
            aria-label={labels.readingRoom}
            hidden
          >
            <button type="button" class="forge-button" id="forge-room-previous" disabled>
              {presenter.previous}
            </button>
            <span id="forge-room-position" data-template={presenter.slide} data-unknown={presenter.unknown}>
              {presenter.unknown}
            </span>
            <button type="button" class="forge-button" id="forge-room-next" disabled>
              {presenter.next}
            </button>
          </nav>
          <script>{raw(roomScript)}</script>
        </div>
        <aside class="forge-room__panel" aria-label={labels.roomPanel}>
          <details id="forge-comments" open>
            <summary>{labels.roomPanel}</summary>
            <CommentsPanel config={config} slug={slug} />
          </details>
        </aside>
      </div>,
      {
        beforeTitle: (
          <p>
            <a href="/artefacts">{labels.roomBack}</a>
          </p>
        ),
        actions: (
          <>
            <a class="forge-button" href={`/artefacts/${slug}`}>
              {labels.roomDetails}
            </a>
            <a
              class="forge-button forge-button--primary"
              id="forge-room-present"
              href={`${roomPath(slug)}?mode=presenter`}
              hidden
            >
              {presenter.present}
            </a>
          </>
        ),
      },
    )
  }),
)

roomPages.get('/view/:slug/notes', presenterNotes)
