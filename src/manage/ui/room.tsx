import { Hono } from 'hono'
import type { Runtime } from '../../config'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import { isDocumentNavigation } from '../../http'
import inlineScripts from '../../reading-room/generated/inline-scripts.json'
import { roomPath, roomSessionPath } from '../../reading-room/paths'
import { roomPanel, roomSessionMarker } from '../../reading-room/room-marker'
import { manageError } from '../access'
import { manageCsp } from '../origin'
import { sessionOperation } from './admin-browser'
import { DocumentDetails } from './artefact-detail'
import { DocumentAccess } from './artefact-sharing'
import { documentPlace } from './document-place'
import { documentView } from './document-view'
import { audienceWindow, presenterConsole } from './presenter'
import { presenterNotes } from './presenter-notes'
import { roomPage } from './room-page'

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

    const mode = url.searchParams.get('mode')
    if (mode === 'presenter' || mode === 'audience') {
      const presenter = mode === 'presenter'
      const actor = await run('manage.room', async ({ actor }, { env }) => {
        await liveHead(env.DB, actor, slug, 'reader')
        return actor
      })
      const scripts = presenter
        ? [inlineScripts.room.hash, inlineScripts.presenter.hash]
        : [inlineScripts.audience.hash]
      c.header(
        'Content-Security-Policy',
        manageCsp(true, undefined, { readOrigin: config.readOrigin, scripts }),
      )
      return presenter ? presenterConsole(c, slug, actor) : audienceWindow(c, slug)
    }

    return run('manage.room', async (operation, runtime) => {
      const view = await documentView(c, operation, t, runtime, slug, documentPlace(slug, 'details'))
      return roomPage(
        c,
        session,
        { ...view, actor: operation.actor },
        {
          open: roomPanel(url.searchParams.get('panel')),
          share: <DocumentAccess {...view} place={documentPlace(slug, 'share')} />,
          details: <DocumentDetails {...view} />,
        },
      )
    })
  }, true),
)

roomPages.get('/view/:slug/notes', presenterNotes)
