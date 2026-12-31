import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { sessionRuntime } from '../../core/mcp-authority'
import { exactTime, time } from '../../dates'
import { messages } from '../../i18n'
import { endOwnConnection, listOwnConnections, type OwnConnection } from '../oauth/own-connections'
import { nextPage, operationBrowser, readAction, sessionOperation } from './admin-browser'
import { delegatedAccountLabels } from './delegated-account-labels'
import { flash } from './flash'
import { inheritedLabels } from './inherited-labels'
import { Action, Badge, Fold, page, pageLink, Table, type UiContext } from './page'

const accessPath = '/account'
const connectionsPath = '/connections'
// A grant ID, never a KV key: a colon would name another record.
const revocation = z.strictObject({
  action: z.literal('revoke'),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
})

// What the application said about the signed-in person for this one operation, read-only: Forge owns
// none of it. This page has no context to describe groups in, and each context has its own powers to open
// access: it counts the groups and says nothing about sharing.
const accessPage = operationBrowser('manage.account', 'member', async (c, session, context) => {
  const { config } = c.env
  const { actor } = context
  if (config.authority.mode !== 'delegated' || !isDelegated(actor))
    throw new Error('This page shows delegated facts')
  const { affiliation, admin, scopes, groups } = actor.delegated
  const t = messages(config)
  const labels = delegatedAccountLabels(config)
  const application = new URL(config.authority.application).host
  return page(
    c,
    session,
    labels.access,
    <>
      <dl class="forge-facts">
        <div>
          <dt>{labels.identity}</dt>
          <dd>
            <strong dir="auto">{session.member.name}</strong> · <code>{session.subject}</code>
          </dd>
        </div>
        <div>
          <dt>{labels.affiliation}</dt>
          <dd>{t.affiliations[affiliation]}</dd>
        </div>
        <div>
          <dt>{labels.administration}</dt>
          <dd>
            {admin && <p>{labels.global}</p>}
            {scopes.length > 0 && (
              <>
                <p>{labels.scoped}</p>
                <p>{labels.more(scopes.length)}</p>
                <p class="forge-admin-meta">{labels.scopedNote}</p>
              </>
            )}
            {!admin && !scopes.length && labels.noAdministration}
          </dd>
        </div>
        <div>
          <dt>{labels.groups}</dt>
          <dd>{groups.length ? <p>{labels.more(groups.length)}</p> : labels.noGroups}</dd>
        </div>
      </dl>
      <section class="forge-panel-card" aria-labelledby="access-change">
        <h2 id="access-change">{labels.changeTitle}</h2>
        <p>
          {config.contractVersion === '3'
            ? inheritedLabels(config).accountChange(application)
            : labels.change(application)}
        </p>
      </section>
    </>,
    { actor, lead: labels.accessLead(application) },
  )
})

function ConnectionRow({ c, connection }: { c: UiContext; connection: OwnConnection }) {
  const { config } = c.env
  const { client, destination, createdAt, endsAt } = connection
  const t = messages(config)
  const labels = delegatedAccountLabels(config)
  const name = client?.name ?? t.consent.localClient
  const target = destination && <code>{destination}</code>
  // Reconnecting a client leaves two lines that only this time tells apart.
  const authorized = exactTime(config, createdAt)
  const connected = <time datetime={new Date(createdAt).toISOString()}>{authorized}</time>
  const ends = endsAt === null ? labels.unfinished : time(config, endsAt)
  return (
    <tr>
      <td title={name}>
        <strong dir="auto">{name}</strong>
        <div>
          <Badge variant={client?.domain ? 'ok' : 'warn'}>
            {client?.domain ? labels.domain : labels.claimed}
          </Badge>
        </div>
        <small class="forge-admin-meta">{labels.recorded}</small>
        <Fold label={labels.destination}>{target}</Fold>
        <Fold label={labels.connected}>{connected}</Fold>
        <Fold label={labels.ends}>{ends}</Fold>
      </td>
      <td class="forge-col--folded">{target}</td>
      <td class="forge-col--folded">{connected}</td>
      <td class="forge-col--folded">{ends}</td>
      <td>
        <div class="forge-row-actions">
          <Action
            path={connectionsPath}
            action="revoke"
            variant="danger"
            label={labels.revoke}
            fields={{ id: connection.id }}
            confirm={{
              title: labels.revokeTitle(name),
              body: `${labels.authorizedOn(authorized)} ${labels.revokeBody}`,
              label: labels.revoke,
              cancel: t.confirmation.cancel,
            }}
          />
        </div>
      </td>
    </tr>
  )
}

// Listing and revoking make no lookup: a person can withdraw a connection while the application is
// unavailable or refuses them. The page therefore shows no right. Nor does it claim that a connection
// still works: the session that a back-channel logout ends is sealed in the grant.
const connectionsPage = sessionOperation(async (c, session, t) => {
  const { config } = c.env
  const runtime = sessionRuntime(c.env, session)
  const labels = delegatedAccountLabels(config)
  if (c.req.method === 'POST') {
    const input = await readAction(c, t, revocation)
    if (input instanceof Response) return input
    const ended = await endOwnConnection(runtime, session.member.id, input.id, Date.now())
    const notice = ended ? labels.revoked : t('not_found')
    return flash(c, session, connectionsPath, notice, { recorded: ended })
  }
  const { connections, nextCursor } = await listOwnConnections(
    runtime,
    session.member.id,
    c.req.query('cursor'),
  )
  return page(
    c,
    session,
    labels.connections,
    <>
      <p class="forge-admin-meta">
        {labels.tokensHint} <a href="/tokens">{t('tokens')}</a>
      </p>
      {connections.length ? (
        <Table
          columns={[
            labels.client,
            { folded: labels.destination },
            { folded: labels.connected },
            { folded: labels.ends },
            t('actions'),
          ]}
        >
          {connections.map((connection) => (
            <ConnectionRow c={c} connection={connection} />
          ))}
        </Table>
      ) : (
        <p class="forge-empty">{labels.noConnections}</p>
      )}
      {nextPage(connectionsPath, nextCursor, t('next'))}
      <section class="forge-panel-card" aria-labelledby="connections-how">
        <h2 id="connections-how">{labels.howTitle}</h2>
        <p>{labels.delay}</p>
        <p>{labels.refresh}</p>
        <p>{labels.reconsent}</p>
        <p>{labels.signedOut}</p>
        {pageLink('/connect', t('connect'))}
      </section>
    </>,
    { lead: labels.connectionsLead },
  )
})

// Delegated only: standalone shows its own membership and administration pages instead.
export function registerDelegatedAccountPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(accessPath, (c, next) => (c.env.config.authority.mode === 'delegated' ? accessPage(c) : next()))
  app.on(['GET', 'POST'], connectionsPath, (c, next) =>
    c.env.config.authority.mode === 'delegated' ? connectionsPage(c) : next(),
  )
}
