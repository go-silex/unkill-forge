import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Runtime } from '../../config'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import { isDocumentNavigation } from '../../http'
import { guestPath, roomPath, roomSessionMarker, roomSessionPath } from '../../reading-room/paths'
import { roomScript } from '../../reading-room/room-script'
import { manageError } from '../access'
import { manageCsp } from '../origin'
import { artefactBrowser } from './admin-pages'
import { artefactLabels } from './artefact-labels'
import { page } from './page'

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
    await liveHead(c.env.env.DB, actor, slug, 'reader')

    const markers = url.searchParams.getAll(roomSessionMarker)
    if (markers.length !== 1 || markers[0] !== '1') {
      if (!isDocumentNavigation(c.req.raw))
        return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
      return c.redirect(`${c.env.config.readOrigin}${roomSessionPath(slug)}${url.search}`, 302)
    }

    const { config } = c.env
    const labels = artefactLabels(config)
    c.header('Content-Security-Policy', manageCsp(true, undefined, config.readOrigin))
    return page(
      c,
      session,
      labels.readingRoom,
      <>
        <p>
          <a href={`/artefacts/${slug}`}>{slug}</a>
        </p>
        <div class="forge-room">
          <div class="forge-room__document">
            <span
              class="forge-room__status"
              id="forge-room-status"
              data-ready={labels.roomReady}
              role="status"
            >
              {labels.roomLoading}
            </span>
            <iframe
              class="forge-room__frame"
              id="forge-room-guest"
              src={`${config.readOrigin}${guestPath(slug)}`}
              title={labels.readingRoom}
            />
            <script>{raw(roomScript)}</script>
          </div>
          <aside class="forge-room__panel" aria-label={labels.roomPanel}>
            <h2>{labels.roomPanel}</h2>
            <p>{labels.roomEmpty}</p>
          </aside>
        </div>
      </>,
    )
  }),
)
