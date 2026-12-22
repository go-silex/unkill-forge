import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Runtime } from '../../config'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import { isDocumentNavigation } from '../../http'
import inlineScripts from '../../reading-room/generated/inline-scripts.json'
import { guestPath, roomPath, roomSessionPath } from '../../reading-room/paths'
import { roomSessionMarker } from '../../reading-room/room-marker'
import { manageError } from '../access'
import { manageCsp } from '../origin'
import { sessionOperation } from './admin-browser'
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
  sessionOperation(async (c, session, t, run) => {
    const url = new URL(c.req.url)
    const slug = c.req.param('slug') ?? ''
    if (!artefactSlug.test(slug) || url.pathname !== roomPath(slug))
      return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const { config } = c.env
    const decide = () =>
      run('manage.room', async ({ actor }, { env }) => ({
        actor,
        artefact: await liveHead(env.DB, actor, slug, 'reader'),
      }))

    const markers = url.searchParams.getAll(roomSessionMarker)
    if (markers.length !== 1 || markers[0] !== '1') {
      // Delegated, the round trip is the same for any slug and discloses nothing: the page it returns
      // to makes the one decision.
      if (config.authority.mode !== 'delegated') await decide()
      if (!isDocumentNavigation(c.req.raw))
        return manageError(config, 404, t('not_found'), { home: '/artefacts' })
      return c.redirect(`${config.readOrigin}${roomSessionPath(slug)}${url.search}`, 302)
    }

    const { actor, artefact } = await decide()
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
        </div>
        <aside class="forge-room__panel" aria-label={labels.roomPanel}>
          <details id="forge-comments" open>
            <summary>{labels.roomPanel}</summary>
            <CommentsPanel config={config} slug={slug} />
          </details>
        </aside>
        <script>{raw(inlineScripts.room.code)}</script>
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
        actor,
      },
    )
  }, true),
)

roomPages.get('/view/:slug/notes', presenterNotes)
