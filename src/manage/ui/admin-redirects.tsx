import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { listRedirects, setRedirects } from '../../core/artefacts'
import { maxRedirectPrefix } from '../../core/read-path'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { browser, nextPage, runAction } from './admin-browser'
import { Action, Fold, page, Table } from './page'

const redirectsPath = '/admin/redirects'
const prefix = z.string().max(maxRedirectPrefix)
const redirectAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), fromPrefix: prefix, toPrefix: prefix }),
  z.strictObject({ action: z.literal('remove'), fromPrefix: prefix }),
])

export function registerRedirectPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(
    redirectsPath,
    browser('admin', async (c, session, actor, t) => {
      const cursor = c.req.query('cursor')
      const actionPath = cursor ? `${redirectsPath}?${new URLSearchParams({ cursor })}` : redirectsPath
      const { redirects, nextCursor } = await listRedirects(c.env, actor, cursor)
      const { adminSheets, confirmation } = messages(c.env.config)
      return page(
        c,
        session,
        t('redirects'),
        <div class="forge-admin-split">
          <aside class="forge-admin-panel forge-admin-panel--first" aria-labelledby="new-redirect">
            <h2 id="new-redirect">{t('newRedirect')}</h2>
            <Action action="add" variant="primary" label={t('addRedirect')}>
              <div>
                <label>
                  {t('fromPrefix')}
                  <input
                    name="fromPrefix"
                    required
                    maxlength={maxRedirectPrefix}
                    placeholder="/a/old/"
                    aria-describedby="redirect-from-hint"
                  />
                </label>
                <small class="forge-admin-meta" id="redirect-from-hint">
                  {t('redirectFromHint')}
                </small>
              </div>
              <div>
                <label>
                  {t('toPrefix')}
                  <input
                    name="toPrefix"
                    required
                    maxlength={maxRedirectPrefix}
                    placeholder="/a/new/"
                    aria-describedby="redirect-to-hint"
                  />
                </label>
                <small class="forge-admin-meta" id="redirect-to-hint">
                  {t('redirectToHint')}
                </small>
              </div>
            </Action>
          </aside>
          <section aria-label={t('redirects')}>
            {redirects.length ? (
              <Table columns={[t('redirectRoute'), { folded: t('createdBy') }, t('actions')]}>
                {redirects.map((entry) => {
                  const creator = (
                    <>
                      {entry.creatorName && <>{entry.creatorName} · </>}
                      {time(c.env.config, entry.createdAt)}
                    </>
                  )
                  return (
                    <tr key={entry.fromPrefix}>
                      <td>
                        <div class="forge-redirect-route">
                          <code>{entry.fromPrefix}</code>
                          <span aria-hidden="true">→</span>
                          <span class="forge-sr-only">{t('redirectTo')}</span>
                          <code>{entry.toPrefix}</code>
                        </div>
                        <Fold label={t('createdBy')}>{creator}</Fold>
                      </td>
                      <td class="forge-col--folded">{creator}</td>
                      <td>
                        <div class="forge-row-actions">
                          <Action
                            action="remove"
                            path={actionPath}
                            variant="danger"
                            label={t('removeRedirect')}
                            fields={{ fromPrefix: entry.fromPrefix }}
                            confirm={{
                              title: adminSheets.removeRedirectTitle(entry.fromPrefix),
                              body: adminSheets.removeRedirectBody,
                              label: t('removeRedirect'),
                              cancel: confirmation.cancel,
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </Table>
            ) : (
              <p class="forge-empty">{t('noRedirects')}</p>
            )}
            {nextPage(redirectsPath, nextCursor, t('next'))}
          </section>
        </div>,
        { lead: t('redirectHelp') },
      )
    }),
  )

  app.post(
    redirectsPath,
    browser('admin', (c, session, actor, t) =>
      runAction(c, session, t, redirectsPath, redirectAction, async (input) => {
        if (input.action === 'add') {
          await setRedirects(c.env, actor, {
            add: [{ fromPrefix: input.fromPrefix, toPrefix: input.toPrefix }],
            remove: [],
          })
          return { message: 'redirectSaved' }
        }
        await setRedirects(c.env, actor, { add: [], remove: [input.fromPrefix] })
        return { message: 'redirectRemoved' }
      }),
    ),
  )
}
