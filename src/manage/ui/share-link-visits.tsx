import { Hono } from 'hono'
import type { Runtime } from '../../config'
import { shareLinkStats } from '../../core/share-link-stats'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { sessionOperation } from './admin-browser'
import { roomPanelPath } from './document-place'
import { page, pageLink } from './page'
import { VisitStats, visitWindow } from './visit-stats'

export const shareLinkPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

shareLinkPages.get(
  '/artefacts/:slug/share-links/:id',
  sessionOperation(async (c, session, t, run) => {
    const { config } = c.env
    const { slug, id } = c.req.param()
    const days = visitWindow.safeParse(c.req.query('days'))
    if (!days.success) return manageError(config, 400, t('malformed'), { home: '/artefacts' })
    const { shareVisits, short } = messages(config)
    return run('manage.share_link_stats', async ({ actor }, runtime) => {
      const link = await shareLinkStats(runtime, actor, { slug, id, days: days.data })
      return page(
        c,
        session,
        link.label || t('unlabeled'),
        <>
          {link.lastVisitAt === null ? (
            <p>{shareVisits.none}</p>
          ) : (
            <dl>
              <dt>{shareVisits.firstVisit}</dt>
              <dd>{time(config, link.firstVisitAt)}</dd>
              <dt>{shareVisits.lastVisit}</dt>
              <dd>{time(config, link.lastVisitAt)}</dd>
            </dl>
          )}
          <VisitStats link={link} labels={short.manage} path={c.req.path} />
        </>,
        { actor, beforeTitle: pageLink(roomPanelPath(slug, 'share'), shareVisits.back) },
      )
    })
  }, true),
)
