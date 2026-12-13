import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { createOwnToken, listOwnTokens, revokeOwnToken } from '../../core/admin'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { browser, nextPage, runAction } from './admin-browser'
import { Action, Badge, Fold, page, Table } from './page'

const tokensPath = '/tokens'
const connectPath = '/connect'
const id = z.uuid()
const maxNameLength = 120
const tokenAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name: z.string().trim().min(1).max(maxNameLength) }),
  z.strictObject({ action: z.literal('revoke'), id }),
])

export function registerTokenPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(
    tokensPath,
    browser('internal', async (c, session, actor, t) => {
      const cursor = c.req.query('cursor')
      const actionPath = cursor ? `${tokensPath}?${new URLSearchParams({ cursor })}` : tokensPath
      const { tokens, nextCursor } = await listOwnTokens(c.env.env.DB, actor.id, cursor)
      const { adminSheets, confirmation, legacy } = messages(c.env.config)
      return page(
        c,
        session,
        t('tokens'),
        <>
          <p class="forge-admin-meta">
            {t('connectHint')} <a href={connectPath}>{t('connect')}</a>
          </p>
          {tokens.length ? (
            <Table
              columns={[
                t('ownCredentialName'),
                { folded: t('ownCredentialPrefix') },
                { folded: t('created') },
                { folded: t('lastUsed') },
                { folded: t('status') },
                t('actions'),
              ]}
            >
              {tokens.map((token) => {
                const prefix = <code>{token.prefix}…</code>
                const created = time(c.env.config, token.createdAt)
                const lastUsed =
                  token.lastUsedAt === null ? t('neverUsed') : time(c.env.config, token.lastUsedAt)
                const active = token.revokedAt === null
                const status = (
                  <>
                    <Badge variant={active ? 'ok' : 'muted'}>{active ? legacy.active : legacy.revoked}</Badge>
                    {!active && (
                      <small class="forge-admin-meta">
                        {t('revokedOn')} {time(c.env.config, token.revokedAt)}
                      </small>
                    )}
                  </>
                )
                return (
                  <tr key={token.id}>
                    <td title={token.name}>
                      <strong>{token.name}</strong>
                      <Fold>{prefix}</Fold>
                      <Fold label={t('created')}>{created}</Fold>
                      <Fold label={t('lastUsed')}>{lastUsed}</Fold>
                      <Fold>{status}</Fold>
                    </td>
                    <td class="forge-col--folded">{prefix}</td>
                    <td class="forge-col--folded">{created}</td>
                    <td class="forge-col--folded">{lastUsed}</td>
                    <td class="forge-col--folded">{status}</td>
                    <td>
                      {active && (
                        <div class="forge-row-actions">
                          <Action
                            path={actionPath}
                            action="revoke"
                            variant="danger"
                            label={t('revokeCredential')}
                            fields={{ id: token.id }}
                            confirm={{
                              title: adminSheets.revokeTokenTitle(token.name),
                              body: adminSheets.revokeTokenBody,
                              label: t('revokeCredential'),
                              cancel: confirmation.cancel,
                            }}
                          />
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </Table>
          ) : (
            <p class="forge-empty">{t('noOwnCredentials')}</p>
          )}
          {nextPage(tokensPath, nextCursor, t('next'))}
        </>,
        {
          lead: t('ownCredentialHelp'),
          actions: (
            <Action
              path={actionPath}
              action="create"
              variant="primary"
              label={t('createCredential')}
              sheet={{
                title: t('createCredential'),
                label: t('createCredential'),
                cancel: confirmation.cancel,
              }}
            >
              <label>
                {t('ownCredentialName')} <input name="name" required maxlength={maxNameLength} />
              </label>
            </Action>
          ),
        },
      )
    }),
  )

  app.post(
    tokensPath,
    browser('internal', (c, session, actor, t) =>
      runAction(c, session, t, tokensPath, tokenAction, async (input) => {
        const { DB: db } = c.env.env
        if (input.action === 'create') {
          const issuer = { id: actor.id, generation: session.generation }
          const secret = await createOwnToken(db, issuer, input.name, Date.now())
          return secret
            ? { message: 'ownCredentialCreated', secret }
            : { message: 'conflict', recorded: false }
        }
        const revoked = await revokeOwnToken(db, actor.id, input.id, Date.now())
        return { message: revoked ? 'ownCredentialRevoked' : 'not_found', recorded: revoked }
      }),
    ),
  )
}
