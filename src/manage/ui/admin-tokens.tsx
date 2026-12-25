import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Actor } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import type { BrowserSession } from '../../core/index'
import { sessionRuntime } from '../../core/mcp-authority'
import { createOwnToken, listOwnTokens, revokeOwnToken } from '../../core/own-tokens'
import { time } from '../../dates'
import { type AdminTranslate, messages } from '../../i18n'
import { browser, nextPage, readAction, runAction, sessionOperation, settleAction } from './admin-browser'
import { CopyField } from './copy'
import { delegatedAccountLabels } from './delegated-account-labels'
import { Action, Badge, Fold, page, pageLink, Table, type UiContext } from './page'

const tokensPath = '/tokens'
const connectPath = '/connect'
const id = z.uuid()
const maxNameLength = 120
const tokenAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name: z.string().trim().min(1).max(maxNameLength) }),
  z.strictObject({ action: z.literal('revoke'), id }),
])

// A delegated token just issued. No stored notice may carry its secret there, so the response to the form
// shows it, once. Nothing is read after the token is written: no later failure may lose its secret.
function createdToken(
  c: UiContext,
  session: BrowserSession,
  t: AdminTranslate,
  { secret, actor }: { secret: string; actor: Actor },
) {
  const labels = messages(c.env.config)
  return page(
    c,
    session,
    t('tokens'),
    <>
      <aside class="forge-notice" role="status" aria-label={labels.notice} data-secret-flash="">
        <p>{t('ownCredentialCreated')}</p>
        <CopyField value={secret} labels={labels} flash />
      </aside>
      {pageLink(tokensPath, t('tokens'))}
    </>,
    { actor, lead: t('ownCredentialHelp') },
  )
}

async function tokenPage(c: UiContext, session: BrowserSession, t: AdminTranslate, db: D1Database) {
  const cursor = c.req.query('cursor')
  const actionPath = cursor ? `${tokensPath}?${new URLSearchParams({ cursor })}` : tokensPath
  const delegated = c.env.config.authority.mode === 'delegated'
  const { tokens, nextCursor } = await listOwnTokens(db, session.member.id, cursor, delegated)
  const { adminSheets, confirmation, legacy } = messages(c.env.config)
  const labels = delegatedAccountLabels(c.env.config)
  return page(
    c,
    session,
    t('tokens'),
    <>
      <p class="forge-admin-meta">
        {t('connectHint')} <a href={connectPath}>{t('connect')}</a>
      </p>
      {delegated && (
        <>
          <p class="forge-admin-meta">
            {labels.connectionsHint} <a href="/connections">{labels.connections}</a>
          </p>
          <p class="forge-admin-meta">{labels.replacement}</p>
        </>
      )}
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
            const lastUsed = token.lastUsedAt === null ? t('neverUsed') : time(c.env.config, token.lastUsedAt)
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
}

// Delegated, listing and revoking need only the holder's live session, never a lookup: a person can
// withdraw their own credential while the application is unavailable or refuses them. A new token is
// an operation, for an internal person.
const delegatedTokens = sessionOperation(async (c, session, t, run) => {
  const {
    env: { DB: db },
  } = sessionRuntime(c.env, session)
  if (c.req.method === 'GET') return tokenPage(c, session, t, db)
  const input = await readAction(c, t, tokenAction)
  if (input instanceof Response) return input
  if (input.action === 'revoke')
    return settleAction(c, session, tokensPath, async () => {
      const revoked = await revokeOwnToken(db, session.member.id, input.id, Date.now(), true)
      return { message: revoked ? 'ownCredentialRevoked' : 'not_found', recorded: revoked }
    })
  const created = await run(
    'manage.create_token',
    async ({ actor }, runtime) => {
      const holder = { id: session.member.id, generation: session.generation }
      const secret = await createOwnToken(runtime.env.DB, holder, input.name, Date.now(), true)
      if (!secret) throw new ArtefactError('conflict', 'The session changed')
      return { secret, actor }
    },
    'internal',
  )
  return createdToken(c, session, t, created)
})

const localTokens = browser('internal', async (c, session, actor, t) => {
  const { DB: db } = c.env.env
  if (c.req.method === 'GET') return tokenPage(c, session, t, db)
  return runAction(c, session, t, tokensPath, tokenAction, async (input) => {
    if (input.action === 'create') {
      const issuer = { id: actor.id, generation: session.generation }
      const secret = await createOwnToken(db, issuer, input.name, Date.now())
      return secret ? { message: 'ownCredentialCreated', secret } : { message: 'conflict', recorded: false }
    }
    const revoked = await revokeOwnToken(db, actor.id, input.id, Date.now())
    return { message: revoked ? 'ownCredentialRevoked' : 'not_found', recorded: revoked }
  })
})

export function registerTokenPages(app: Hono<{ Bindings: Runtime }>) {
  app.on(['GET', 'POST'], tokensPath, (c) =>
    c.env.config.authority.mode === 'delegated' ? delegatedTokens(c) : localTokens(c),
  )
}
