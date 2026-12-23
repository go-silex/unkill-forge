import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { externalSharingCapability } from '../../core/external-sharing'
import { isShortCode } from '../../core/short-codes'
import { arrivalShortLink } from '../../core/short-link-access'
import {
  createShortLink,
  deleteShortLink,
  listShortLinks,
  maxShortLinkQuery,
  shortLinkStats,
  updateShortLink,
} from '../../core/short-links'
import { targetDocument } from '../../core/short-targets'
import { messages } from '../../i18n'
import type { enShort } from '../../i18n-short'
import { manageError } from '../access'
import { nextPage, operationBrowser, readAction, sessionOperation } from './admin-browser'
import { flash } from './flash'
import { Action, Badge, page, pageLink, Table, type UiContext } from './page'
import { LinkSharingNote } from './sharing-notes'
import { CountCells, VisitStats, visitWindow } from './visit-stats'

export const shortLinkPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const linksPath = '/links'
const detailRoute = '/links/:code'
const detailPath = (code: string) => `${linksPath}/${encodeURIComponent(code)}`
const createAction = z.strictObject({
  action: z.literal('create'),
  code: z.string().optional(),
  target: z.string(),
})
const detailAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('retarget'), id: z.uuid(), target: z.string() }),
  z.strictObject({ action: z.literal('delete'), id: z.uuid() }),
])

type Labels = typeof enShort.manage
type LinkTarget = { type: 'url'; url: string } | { type: 'share'; slug: string | null; active: boolean }

// Without a short origin, the routes do not exist.
const withShortOrigin = (route: (c: UiContext) => Promise<Response>) => async (c: UiContext) =>
  c.env.config.shortOrigin ? route(c) : c.notFound()

function Target({ target, labels }: { target: LinkTarget; labels: Labels }) {
  if (target.type === 'url') return <code>{target.url}</code>
  return (
    <>
      <code>{target.slug ?? labels.share}</code>{' '}
      <Badge variant={target.active ? 'ok' : 'warn'}>{target.active ? labels.active : labels.expired}</Badge>
    </>
  )
}

function TargetField({ labels, value }: { labels: Labels; value?: string }) {
  return (
    <label>
      {labels.target} <input type="url" name="target" value={value} maxlength={4096} required />
    </label>
  )
}

shortLinkPages.get(
  linksPath,
  withShortOrigin(
    operationBrowser('manage.short_links', 'internal', async (c, session, { actor }, t, runtime) => {
      const q = c.req.query('q') ?? ''
      const [{ shortLinks, nextCursor }, capable] = await Promise.all([
        listShortLinks(runtime, actor, q, c.req.query('cursor')),
        externalSharingCapability(runtime.env.DB, c.env.config, actor),
      ])
      const labels = messages(c.env.config).short.manage
      return page(
        c,
        session,
        labels.title,
        <>
          <div class="forge-toolbar">
            <form class="forge-action" method="get" action={linksPath}>
              <label>
                {labels.searchQuery} <input type="search" name="q" value={q} maxlength={maxShortLinkQuery} />
              </label>
              <button class="forge-button forge-button--primary" type="submit">
                {t('search')}
              </button>
            </form>
          </div>
          <section class="forge-admin-panel" aria-labelledby="new-short-link">
            <h2 id="new-short-link">{labels.newLink}</h2>
            <LinkSharingNote config={c.env.config} capable={capable} reason="missingShortLink" />
            <Action action="create" path={linksPath} variant="primary" label={labels.create}>
              <TargetField labels={labels} />
              <label>
                {labels.optionalCode} <input type="text" name="code" maxlength={64} />
              </label>
            </Action>
          </section>
          {shortLinks.length ? (
            <Table
              columns={[
                labels.code,
                labels.url,
                labels.target,
                t('createdBy'),
                labels.visits,
                labels.nonBotVisits,
              ]}
            >
              {shortLinks.map((link) => (
                <tr key={link.id}>
                  <td>
                    <a href={detailPath(link.code)}>{link.code}</a>
                  </td>
                  <td>
                    <a href={link.url}>{link.url}</a>
                  </td>
                  <td>
                    <Target target={link.target} labels={labels} />
                  </td>
                  <td>{link.createdBy.name}</td>
                  <CountCells visits={link.visits} nonBotVisits={link.nonBotVisits} />
                </tr>
              ))}
            </Table>
          ) : (
            <p class="forge-empty">{t('noResults')}</p>
          )}
          {nextPage(linksPath, nextCursor, t('next'), q ? new URLSearchParams({ q }) : undefined)}
        </>,
        { actor },
      )
    }),
  ),
)

shortLinkPages.post(
  linksPath,
  withShortOrigin(
    sessionOperation(async (c, session, t, run) => {
      const input = await readAction(c, t, createAction)
      if (input instanceof Response) return input
      const { code, target } = input
      return run(
        'manage.short_link_create',
        async ({ actor }, runtime) => {
          const link = await createShortLink(runtime, actor, { code: code || undefined, target })
          const created = messages(c.env.config).short.manage.created
          return flash(c, session, detailPath(link.code), created, { recorded: true, list: linksPath, actor })
        },
        'internal',
        await targetDocument(c.env.config, target),
      )
    }),
  ),
)

shortLinkPages.get(
  detailRoute,
  withShortOrigin(
    sessionOperation(async (c, session, t, run) => {
      const code = c.req.param('code')
      if (!code || !isShortCode(code))
        return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
      const days = visitWindow.safeParse(c.req.query('days'))
      if (!days.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
      return run(
        'manage.short_link',
        async ({ actor }, runtime) => {
          const [link, capable] = await Promise.all([
            shortLinkStats(runtime, actor, code, days.data),
            externalSharingCapability(runtime.env.DB, c.env.config, actor),
          ])
          const {
            short: { manage: labels },
            confirmation,
          } = messages(c.env.config)
          const path = detailPath(link.code)
          return page(
            c,
            session,
            link.code,
            <>
              <dl>
                <dt>{labels.url}</dt>
                <dd>
                  <a href={link.url}>{link.url}</a>
                </dd>
                <dt>{labels.target}</dt>
                <dd>
                  <Target target={link.target} labels={labels} />
                </dd>
              </dl>
              <LinkSharingNote config={c.env.config} capable={capable} reason="missingRetarget" />
              <div class="forge-toolbar">
                <Action
                  action="retarget"
                  path={path}
                  fields={{ id: link.id }}
                  variant="primary"
                  label={labels.retarget}
                >
                  <TargetField
                    labels={labels}
                    value={link.target.type === 'url' ? link.target.url : undefined}
                  />
                </Action>
                <Action
                  action="delete"
                  path={path}
                  fields={{ id: link.id }}
                  variant="danger"
                  label={labels.delete}
                  confirm={{
                    title: labels.deleteTitle(link.code),
                    body: labels.deleteBody,
                    label: labels.delete,
                    cancel: confirmation.cancel,
                  }}
                />
              </div>
              <VisitStats link={link} labels={labels} path={path} />
            </>,
            { actor, beforeTitle: pageLink(linksPath, labels.title) },
          )
        },
        'internal',
      )
    }),
  ),
)

shortLinkPages.post(
  detailRoute,
  withShortOrigin(
    sessionOperation(async (c, session, t, run) => {
      const code = c.req.param('code')
      if (!code || !isShortCode(code))
        return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
      const input = await readAction(c, t, detailAction)
      if (input instanceof Response) return input
      const labels = messages(c.env.config).short.manage
      // The form names its link by ID; the destination is the one its code had when the form arrived.
      const expected = { ...(await arrivalShortLink(c.env.env.DB, code)), id: input.id }
      return run(
        'manage.short_link_action',
        async ({ actor }, runtime) => {
          if (input.action === 'delete') {
            await deleteShortLink(runtime, actor, code, expected)
            return flash(c, session, linksPath, labels.deleted, { recorded: true, actor })
          }
          await updateShortLink(runtime, actor, { code, target: input.target }, expected)
          return flash(c, session, detailPath(code), labels.retargeted, {
            recorded: true,
            list: linksPath,
            actor,
          })
        },
        'internal',
        input.action === 'retarget' ? await targetDocument(c.env.config, input.target) : undefined,
      )
    }),
  ),
)
