import type { Config } from '../../config'
import type { Member } from '../../core'
import type { BotDetails as BotDetailsData } from '../../core/admin'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { withQuery } from './member-admin'
import { Action, Avatar, Badge, pageLink } from './page'

export const botsPath = '/admin/bots'

export function BotStatus({ config, status }: { config: Config; status: Member['status'] }) {
  const { legacy } = messages(config)
  return <Badge variant={status === 'active' ? 'ok' : 'muted'}>{legacy[status]}</Badge>
}

export function BotDetails({
  config,
  details: { bot, tokens, nextCursor },
  after,
  tokenAfter,
}: {
  config: Config
  details: BotDetailsData
  after?: string
  tokenAfter?: string
}) {
  const { admin, affiliations, confirmation, legacy, robots, roles } = messages(config)
  const path = withQuery(botsPath, { after, bot: bot.id, tokenAfter })
  const nextRole = bot.role === 'admin' ? 'member' : 'admin'
  return (
    <aside class="forge-admin-panel" id="bot-tokens" aria-labelledby="robot-name">
      <div class="forge-member-identity">
        <Avatar name={bot.name} />
        <h2 id="robot-name">{bot.name}</h2>
      </div>
      <p>
        {roles[bot.role]} · {affiliations.internal} · <BotStatus config={config} status={bot.status} /> ·{' '}
        {admin.created} {time(config, bot.createdAt)}
      </p>
      <h3>{robots.credentials}</h3>
      {tokens.length ? (
        <ul class="forge-credentials">
          {tokens.map((token) => (
            <li key={token.id}>
              <div>
                <strong>{token.revokedAt === null ? token.name : <s>{token.name}</s>}</strong>{' '}
                <code>{token.prefix}…</code>
                <div class="forge-admin-meta">
                  {token.lastUsedAt === null ? admin.neverUsed : time(config, token.lastUsedAt)}
                </div>
              </div>
              <div class="forge-row-actions">
                <Badge variant={token.revokedAt === null ? 'ok' : 'muted'}>
                  {token.revokedAt === null ? legacy.active : legacy.revoked}
                </Badge>
                {token.revokedAt === null && (
                  <Action
                    path={path}
                    action="revoke"
                    variant="danger"
                    label={legacy.revoke}
                    fields={{ id: token.id }}
                    confirm={{
                      title: robots.revokeTitle(token.name),
                      body: robots.revokeBody,
                      label: legacy.revoke,
                      cancel: confirmation.cancel,
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p class="forge-empty">{legacy.emptyCredentials}</p>
      )}
      {nextCursor &&
        pageLink(
          `${withQuery(botsPath, { after, bot: bot.id, tokenAfter: nextCursor })}#bot-tokens`,
          legacy.nextCredentials,
        )}
      {bot.status === 'active' && (
        <>
          <h3>{robots.newCredential}</h3>
          <Action
            path={path}
            action="token"
            label={robots.createCredential}
            fields={{ id: bot.id, role: bot.role, generation: String(bot.generation) }}
          >
            <label>
              {robots.credentialName} <input name="name" required maxlength={120} />
            </label>
          </Action>
        </>
      )}
      {bot.status !== 'pending' && (
        <section class="forge-bot-controls">
          <h3>{robots.settings}</h3>
          <div class="forge-row-actions">
            {bot.status === 'active' && (
              <Action
                path={path}
                action="role"
                label={robots.changeRole(roles[nextRole])}
                fields={{ id: bot.id, role: nextRole }}
                confirm={{
                  title: robots.changeRoleTitle(bot.name, roles[nextRole]),
                  body: robots.changeRoleBody,
                  label: robots.changeRole(roles[nextRole]),
                  cancel: confirmation.cancel,
                }}
              />
            )}
            {bot.status === 'active' ? (
              <Action
                path={path}
                action="remove"
                label={robots.deactivate}
                variant="danger"
                fields={{ id: bot.id, expect: 'active' }}
                confirm={{
                  title: robots.deactivateTitle(bot.name),
                  body: robots.deactivateBody,
                  label: robots.deactivate,
                  cancel: confirmation.cancel,
                }}
              />
            ) : (
              <Action path={path} action="reinstate" label={robots.reactivate} fields={{ id: bot.id }} />
            )}
          </div>
        </section>
      )}
    </aside>
  )
}
