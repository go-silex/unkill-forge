import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import {
  createShortLink,
  deleteShortLink,
  isShortCode,
  listShortLinks,
  maxShortLinkQuery,
  shortLinkStats,
  updateShortLink,
} from '../../core/short-links'
import { readForm } from '../../http'
import { messages } from '../../i18n'
import type { enShort } from '../../i18n-short'
import { manageError } from '../access'
import { browser, nextPage } from './admin-pages'
import { Action, Badge, flash, page, pageLink, Table } from './page'

export const shortLinkPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const linksPath = '/links'
const detailRoute = '/links/:code'
const detailPath = (code: string) => `${linksPath}/${encodeURIComponent(code)}`
const windows = ['7', '30', '90'] as const
const windowSchema = z.enum(windows).default('30')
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
type Counts = { visits: number; nonBotVisits: number }
type Bucket = Counts & Record<string, string | null>
type Breakdown = Counts & { byDay: Bucket[]; byCountry: Bucket[]; byReferrer: Bucket[] }

const shortBrowser: typeof browser = (minimum, handler) => {
  const available = browser(minimum, handler)
  return async (c) => (c.env.config.shortOrigin ? available(c) : c.notFound())
}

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

function CountCells({ visits, nonBotVisits }: Counts) {
  return (
    <>
      <td>{visits}</td>
      <td>{nonBotVisits}</td>
    </>
  )
}

shortLinkPages.get(
  linksPath,
  shortBrowser('viewer', async (c, session, actor, t) => {
    const q = c.req.query('q') ?? ''
    const { shortLinks, nextCursor } = await listShortLinks(c.env, actor, q, c.req.query('cursor'))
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
        {actor.role !== 'viewer' && (
          <section class="forge-admin-panel" aria-labelledby="new-short-link">
            <h2 id="new-short-link">{labels.newLink}</h2>
            <Action action="create" path={linksPath} variant="primary" label={labels.create}>
              <TargetField labels={labels} />
              <label>
                {labels.optionalCode} <input type="text" name="code" maxlength={64} />
              </label>
            </Action>
          </section>
        )}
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
    )
  }),
)

shortLinkPages.post(
  linksPath,
  shortBrowser('publisher', async (c, session, actor, t) => {
    const form = await readForm(c.req.raw)
    const parsed = createAction.safeParse(form && Object.fromEntries(form))
    if (!parsed.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
    const { code, target } = parsed.data
    const link = await createShortLink(c.env, actor, { code: code || undefined, target })
    return flash(c, session, detailPath(link.code), messages(c.env.config).short.manage.created)
  }),
)

function VisitBreakdown({ stats, labels }: { stats: Breakdown; labels: Labels }) {
  if (stats.visits === 0) return <p class="forge-empty">{labels.noVisits}</p>
  const groups = [
    [labels.byDay, 'day', stats.byDay, labels.unknown],
    [labels.byCountry, 'country', stats.byCountry, labels.unknown],
    [labels.byReferrer, 'host', stats.byReferrer, labels.noReferrer],
  ] as const
  return (
    <>
      {groups.map(([title, field, rows, missing]) => (
        <section aria-label={title}>
          <h3>{title}</h3>
          <Table columns={[title, labels.visits, labels.nonBotVisits]}>
            {rows.map((row) => (
              <tr>
                <th scope="row">{row[field] ?? missing}</th>
                <CountCells visits={row.visits} nonBotVisits={row.nonBotVisits} />
              </tr>
            ))}
          </Table>
        </section>
      ))}
    </>
  )
}

shortLinkPages.get(
  detailRoute,
  shortBrowser('viewer', async (c, session, actor, t) => {
    const code = c.req.param('code')
    if (!code || !isShortCode(code))
      return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const days = windowSchema.safeParse(c.req.query('days'))
    if (!days.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
    const link = await shortLinkStats(c.env, actor, code, Number(days.data))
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
        {actor.role !== 'viewer' && (
          <div class="forge-toolbar">
            <Action
              action="retarget"
              path={path}
              fields={{ id: link.id }}
              variant="primary"
              label={labels.retarget}
            >
              <TargetField labels={labels} value={link.target.type === 'url' ? link.target.url : undefined} />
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
        )}
        <section aria-label={labels.visitStats}>
          <h2>{labels.visitStats}</h2>
          <Table columns={[labels.period, labels.visits, labels.nonBotVisits]}>
            <tr>
              <th scope="row">{labels.lifetime}</th>
              <CountCells visits={link.visits} nonBotVisits={link.nonBotVisits} />
            </tr>
            <tr>
              <th scope="row">{labels.days(link.stats.days)}</th>
              <CountCells visits={link.stats.visits} nonBotVisits={link.stats.nonBotVisits} />
            </tr>
          </Table>
          <div class="forge-toolbar">
            <form class="forge-action" method="get" action={path}>
              <label>
                {labels.period}{' '}
                <select name="days">
                  {windows.map((value) => (
                    <option value={value} selected={value === days.data}>
                      {labels.days(Number(value))}
                    </option>
                  ))}
                </select>
              </label>
              <button class="forge-button" type="submit">
                {labels.show}
              </button>
            </form>
          </div>
          <VisitBreakdown stats={link.stats} labels={labels} />
        </section>
      </>,
      { beforeTitle: pageLink(linksPath, labels.title) },
    )
  }),
)

shortLinkPages.post(
  detailRoute,
  shortBrowser('publisher', async (c, session, actor, t) => {
    const code = c.req.param('code')
    if (!code || !isShortCode(code))
      return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const form = await readForm(c.req.raw)
    const parsed = detailAction.safeParse(form && Object.fromEntries(form))
    if (!parsed.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
    const labels = messages(c.env.config).short.manage
    const input = parsed.data
    if (input.action === 'delete') {
      await deleteShortLink(c.env, actor, code, input.id)
      return flash(c, session, linksPath, labels.deleted)
    }
    await updateShortLink(c.env, actor, { code, target: input.target }, input.id)
    return flash(c, session, detailPath(code), labels.retargeted)
  }),
)
