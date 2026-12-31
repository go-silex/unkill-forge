import type { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import { z } from 'zod'
import type { Runtime } from '../../config'
import {
  deletedRetentionMs,
  listDeletedArtefacts,
  listEligibleOwners,
  listInactiveOwners,
  restoreDeletedArtefact,
  transferArtefact,
} from '../../core/artefacts'
import { purgeArtefact } from '../../core/purge'
import { artefactPath } from '../../core/read-path'
import { absoluteTime, time } from '../../dates'
import { type AdminTranslate, messages } from '../../i18n'
import {
  type ActionResult,
  browser,
  nextPage,
  operationBrowser,
  readAction,
  runAction,
  sessionOperation,
  settleAction,
} from './admin-browser'
import { artefactLabels } from './artefact-labels'
import { InactiveOwners, ownerQuery, ownersPath } from './artefact-owners'
import { cataloguePath } from './catalogue-page'
import { contextRankLabels } from './context-rank-labels'
import { Action, Badge, Fold, Notice, page, Table, type TableColumn } from './page'
import { RestoredRoutes } from './restored-routes'

const deletedPath = '/admin/deleted'
const detailPath = (slug: string) => `${cataloguePath}/${slug}`
const hourMs = 60 * 60 * 1_000
const dayMs = 24 * hourMs
const id = z.uuid()
const slug = z
  .string()
  .max(64)
  .refine((value) => artefactPath(`/a/${value}`)?.slug === value)
const transferFields = { artefactId: id, expectedOwnerId: id, newOwnerId: id }
const inactiveOwnerAction = z.strictObject({ action: z.literal('transfer'), slug, ...transferFields })
const restoreAction = z.strictObject({ action: z.literal('restore'), slug, artefactId: id })
const purgeAction = z.strictObject({ action: z.literal('purge'), slug, id })
const deletedAction = z.discriminatedUnion('action', [restoreAction, purgeAction])
// Delegated mode shows what a restore brings back, so its form names the deletion this belongs to.
const delegatedDeletedAction = z.discriminatedUnion('action', [
  restoreAction.extend({ deletedAt: z.coerce.number().int().positive() }),
  purgeAction,
])
type DeletedAction = z.infer<typeof deletedAction> | z.infer<typeof delegatedDeletedAction>

function table(columns: TableColumn[], rows: Child[], t: AdminTranslate) {
  if (rows.length === 0) return <p class="forge-empty">{t('noResults')}</p>
  return <Table columns={columns}>{rows}</Table>
}

export function registerOwnerAndDeletedPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(
    ownersPath,
    browser('admin', async (c, session, actor, t) => {
      const cursor = c.req.query('cursor')
      const { config } = c.env
      const { artefacts, nextCursor } = await listInactiveOwners(c.env, actor, cursor)
      const selected = c.req.query('ownerFor')
      const target = artefacts.find(({ slug }) => slug === selected)
      const query = ownerQuery(c.req.query('ownerQuery'))
      const owners = target
        ? (await listEligibleOwners(c.env, actor, target.slug, target.id, query)).owners
        : []
      return page(
        c,
        session,
        artefactLabels(config).inactiveOwners,
        <>
          <InactiveOwners {...{ config, t, artefacts, selected, owners, query, cursor }} />
          {nextPage(ownersPath, nextCursor, t('next'))}
        </>,
      )
    }),
  )

  app.post(
    ownersPath,
    browser('admin', (c, session, actor, t) => {
      const cursor = c.req.query('cursor')
      const path = cursor ? `${ownersPath}?${new URLSearchParams({ cursor })}` : ownersPath
      return runAction(c, session, t, path, inactiveOwnerAction, async (input) => {
        await transferArtefact(
          c.env,
          actor,
          input.slug,
          input.newOwnerId,
          input.expectedOwnerId,
          input.artefactId,
        )
        return { notice: artefactLabels(c.env.config).ownershipTransferred }
      })
    }),
  )

  app.get(
    deletedPath,
    operationBrowser('manage.deleted', 'admin', async (c, session, { actor }, t, runtime) => {
      const now = Date.now()
      const cursor = c.req.query('cursor')
      const actionPath = cursor ? `${deletedPath}?${new URLSearchParams({ cursor })}` : deletedPath
      const { artefacts, nextCursor } = await listDeletedArtefacts(runtime, actor, cursor, now)
      const { adminSheets, confirmation } = messages(c.env.config)
      // The address tells two documents with one name apart before one is erased for good. Another page
      // may hold the second one.
      const nameOf = (entry: (typeof artefacts)[number]) => entry.title?.trim() || entry.slug
      const names = Map.groupBy(artefacts, nameOf)
      const paged = !!(cursor || nextCursor)
      return page(
        c,
        session,
        t('deleted'),
        <>
          <Notice config={c.env.config} tone="warn">
            <p>{t('purgeHelp')}</p>
          </Notice>
          {c.env.config.authority.mode === 'delegated' && <p>{contextRankLabels(c.env.config).rule}</p>}
          {table(
            [t('title'), { folded: t('deletedAt') }, { folded: t('status') }, t('actions')],
            artefacts.map((entry) => {
              const deletedAt = time(c.env.config, entry.deletedAt)
              const name = nameOf(entry)
              const ambiguous = name !== entry.slug && (paged || names.get(name)?.length !== 1)
              const deadline = entry.deletedAt === null ? null : entry.deletedAt + deletedRetentionMs
              const remaining = deadline === null ? 0 : deadline - now
              const unit = remaining >= dayMs ? 'day' : 'hour'
              const quantity = Math.floor(remaining / (unit === 'day' ? dayMs : hourMs))
              const { access } = entry
              const status = (
                <>
                  <Badge variant={entry.purging ? 'warn' : entry.restorable ? 'ok' : 'muted'}>
                    {t(entry.purging ? 'purging' : entry.restorable ? 'restorable' : 'expired')}
                  </Badge>
                  {entry.restorable && (
                    <small class="forge-admin-meta" title={absoluteTime(c.env.config, deadline)}>
                      {adminSheets.restoreWindow(quantity, unit)}
                    </small>
                  )}
                </>
              )
              return (
                <tr>
                  <td title={name}>
                    <strong>{name}</strong>
                    {ambiguous && <code class="forge-admin-meta">{entry.slug}</code>}
                    <Fold label={t('deletedAt')}>{deletedAt}</Fold>
                    <Fold>{status}</Fold>
                    {access && <RestoredRoutes config={c.env.config} t={t} access={access} />}
                  </td>
                  <td class="forge-col--folded">{deletedAt}</td>
                  <td class="forge-col--folded">{status}</td>
                  <td>
                    <div class="forge-row-actions">
                      {entry.restorable && (
                        <Action
                          path={actionPath}
                          action="restore"
                          label={t('restoreDeleted')}
                          fields={{
                            slug: entry.slug,
                            artefactId: entry.id,
                            ...(access && { deletedAt: String(entry.deletedAt) }),
                          }}
                        />
                      )}
                      <Action
                        path={actionPath}
                        action="purge"
                        variant="danger"
                        label={t(entry.purging ? 'resumePurge' : 'purge')}
                        fields={{ id: entry.id, slug: entry.slug }}
                        confirm={
                          entry.purging
                            ? undefined
                            : {
                                title: confirmation.purgeTitle(ambiguous ? `${name} (${entry.slug})` : name),
                                body: confirmation.purgeBody,
                                label: confirmation.purgeLabel,
                                cancel: confirmation.cancel,
                              }
                        }
                      />
                    </div>
                  </td>
                </tr>
              )
            }),
            t,
          )}
          {nextPage(deletedPath, nextCursor, t('next'))}
        </>,
        { actor },
      )
    }),
  )

  app.post(
    deletedPath,
    sessionOperation(async (c, session, t, run) => {
      const cursor = c.req.query('cursor')
      const path = cursor ? `${deletedPath}?${new URLSearchParams({ cursor })}` : deletedPath
      const schema: z.ZodType<DeletedAction> =
        c.env.config.authority.mode === 'delegated' ? delegatedDeletedAction : deletedAction
      const input = await readAction(c, t, schema)
      if (input instanceof Response) return input
      return settleAction(c, session, path, () =>
        run(
          'manage.deleted_action',
          async ({ actor, groups }, runtime): Promise<ActionResult> => {
            if (input.action === 'restore') {
              await restoreDeletedArtefact(
                runtime,
                actor,
                input.slug,
                input.artefactId,
                groups,
                'deletedAt' in input ? input.deletedAt : undefined,
              )
              return { message: 'artefactRestored', path: detailPath(input.slug), actor }
            }
            const { done } = await purgeArtefact(runtime, actor, input.id, input.slug)
            // A purge step resumes safely, so a failed notice keeps the 503.
            return { message: done ? 'purgeDone' : 'purgePending', recorded: false }
          },
          'admin',
          { id: input.action === 'restore' ? input.artefactId : input.id },
        ),
      )
    }),
  )
}
