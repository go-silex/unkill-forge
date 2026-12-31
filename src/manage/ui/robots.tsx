import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import {
  botCredentialSummaryLimit,
  changeBot,
  changeBotRole,
  createApiToken,
  createBot,
  getBotDetails,
  listMembers,
  revokeApiToken,
  summarizeBotCredentials,
} from '../../core/admin'
import { adminCountLimit } from '../../core/pagination'
import { time } from '../../dates'
import { readForm } from '../../http'
import { manageError } from '../access'
import { flash } from './flash'
import { idSchema, memberAdmin, roleSchema, withQuery } from './member-admin'
import { Action, Fold, page, pageLink, Table } from './page'
import { BotDetails, BotStatus, botsPath } from './robot-details'

export const robotPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const labelSchema = z.string().trim().min(1).max(120)
const botAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name: labelSchema }),
  z.strictObject({
    action: z.literal('token'),
    id: idSchema,
    name: labelSchema,
    role: roleSchema,
    generation: z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .transform(Number)
      .pipe(z.int().nonnegative()),
  }),
  z.strictObject({ action: z.literal('role'), id: idSchema, role: roleSchema }),
  z.strictObject({ action: z.literal('revoke'), id: idSchema }),
  z.strictObject({ action: z.literal('remove'), id: idSchema, expect: z.literal('active').optional() }),
  z.strictObject({ action: z.literal('reinstate'), id: idSchema }),
])

robotPages.get(botsPath, async (c) => {
  const admin = await memberAdmin(c)
  if (admin instanceof Response) return admin
  const { session, config, db, common, text, actor } = admin
  const { robots, confirmation } = common
  const after = idSchema.safeParse(c.req.query('after')).data
  const botId = idSchema.safeParse(c.req.query('bot')).data
  const tokenAfter = idSchema.safeParse(c.req.query('tokenAfter')).data
  const [{ members: bots, nextCursor }, details] = await Promise.all([
    listMembers(db, actor, { kind: 'bot', after }),
    botId ? getBotDetails(db, actor, botId, tokenAfter) : null,
  ])
  const summaries = await summarizeBotCredentials(
    db,
    bots.map(({ id }) => id),
  )
  const botList = (
    <section aria-label={common.bots}>
      {bots.length ? (
        <Table
          columns={[
            text.botName,
            { folded: text.role },
            { folded: common.membership.affiliation },
            { folded: common.admin.status },
            robots.activeCredentials,
            { folded: common.admin.lastUsed },
          ]}
        >
          {bots.map((bot) => {
            const [active, lastUsedAt, sampled] = summaries.get(bot.id) ?? [0, null, 0]
            const capped = sampled === botCredentialSummaryLimit
            const lastUse =
              lastUsedAt === null ? (
                capped ? (
                  robots.unavailable
                ) : (
                  common.admin.neverUsed
                )
              ) : (
                <>
                  {time(config, lastUsedAt)}
                  {capped && <small class="forge-admin-meta">{robots.sampled}</small>}
                </>
              )
            const status = <BotStatus config={config} status={bot.status} />
            const selected = bot.id === details?.bot.id
            return (
              <tr key={bot.id}>
                <td>
                  <a
                    href={`${withQuery(botsPath, { after, bot: bot.id })}#bot-tokens`}
                    aria-current={selected ? 'true' : undefined}
                  >
                    {bot.name}
                  </a>
                  <Fold label={text.role}>{common.roles[bot.role]}</Fold>
                  <Fold label={common.membership.affiliation}>{common.affiliations.internal}</Fold>
                  <Fold>{status}</Fold>
                  <Fold label={common.admin.lastUsed}>{lastUse}</Fold>
                </td>
                <td class="forge-col--folded">{common.roles[bot.role]}</td>
                <td class="forge-col--folded">{common.affiliations.internal}</td>
                <td class="forge-col--folded">{status}</td>
                <td>{capped ? `${Math.min(active, adminCountLimit)}+` : active}</td>
                <td class="forge-col--folded">{lastUse}</td>
              </tr>
            )
          })}
        </Table>
      ) : (
        <p class="forge-empty">{robots.empty}</p>
      )}
      {nextCursor &&
        pageLink(withQuery(botsPath, { after: nextCursor, bot: details?.bot.id, tokenAfter }), text.nextBots)}
    </section>
  )
  return page(
    c,
    session,
    common.bots,
    details ? (
      <div class="forge-admin-split">
        {botList}
        <BotDetails config={config} details={details} after={after} tokenAfter={tokenAfter} />
      </div>
    ) : (
      botList
    ),
    {
      lead: robots.lead,
      actions: (
        <Action
          path={botsPath}
          action="create"
          variant="primary"
          label={text.createBot}
          sheet={{ title: text.createBot, label: text.createBot, cancel: confirmation.cancel }}
        >
          <label>
            {text.botName} <input name="name" required maxlength={120} />
          </label>
        </Action>
      ),
    },
  )
})

robotPages.post(botsPath, async (c) => {
  const admin = await memberAdmin(c)
  if (admin instanceof Response) return admin
  const {
    session,
    text,
    actor,
    common: { robots },
  } = admin
  const fields = await readForm(c.req.raw)
  const form = botAction.safeParse(fields ? Object.fromEntries(fields) : null)
  if (!form.success) return manageError(c.env.config, 400, text.invalidBotAction, { home: '/artefacts' })
  const { data } = form
  const after = idSchema.safeParse(c.req.query('after')).data
  const now = Date.now()
  if (data.action === 'token') {
    const issued = await createApiToken(c.env, session, data.id, data.name, now, {
      role: data.role,
      generation: data.generation,
    })
    const path = withQuery(botsPath, { after, bot: data.id })
    return issued
      ? flash(
          c,
          session,
          path,
          text.credentialCreated.replace('{bot}', () => issued.ownerName),
          { secret: issued.token, recorded: true },
        )
      : flash(c, session, path, text.credentialNotAllowed)
  }
  if (data.action === 'create') {
    const created = await createBot(c.env, actor, data.name, now)
    return flash(c, session, botsPath, created ? text.botCreated : text.botNotAllowed, { recorded: created })
  }
  if (data.action === 'role') {
    const changed = await changeBotRole(c.env, session, data.id, data.role, now)
    const path = withQuery(botsPath, { after, bot: data.id })
    return flash(c, session, path, changed ? robots.roleDone : robots.roleNotAllowed, { recorded: changed })
  }
  if (data.action !== 'revoke') {
    const changed = await changeBot(
      c.env,
      session,
      data.id,
      data.action,
      now,
      'expect' in data ? data.expect : undefined,
    )
    const path = withQuery(botsPath, { after, bot: data.id })
    return flash(c, session, path, changed ? robots[data.action] : text.botNotAllowed, { recorded: changed })
  }
  const revoked = await revokeApiToken(c.env, actor, data.id, now)
  const bot = idSchema.safeParse(c.req.query('bot')).data
  const tokenAfter = idSchema.safeParse(c.req.query('tokenAfter')).data
  const path = withQuery(botsPath, { after, bot, tokenAfter })
  return flash(c, session, path, revoked ? text.credentialRevoked : text.botNotAllowed, { recorded: revoked })
})
