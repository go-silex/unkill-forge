import { z } from 'zod'
import type { Runtime } from '../../config'
import type { DocumentName } from '../../core/creation-context'
import { type OperationContext, runOperation } from '../../core/operation'
import { arrivalShortLink, type ShortLinkState } from '../../core/short-link-access'
import {
  createShortLink,
  deleteShortLink,
  listShortLinks,
  listShortLinkVisits,
  maxShortLinkQuery,
  shortLinkStats,
  updateShortLink,
} from '../../core/short-links'
import { targetDocument } from '../../core/short-targets'
import { maxStatsDays } from '../../core/visits'
import type { McpCaller } from './index'
import { tool } from './tool'

const code = z.string().min(1).max(64)
const target = z.string().min(1).max(4096)
const cursor = z.string().max(4096).optional()

// The row ID binds Manage forms; agents address short links by code.
function withoutId<T extends { id: string }>({ id: _id, ...link }: T) {
  return link
}

// Each call is one operation (#356). A code names the link it named on arrival, never one that took the
// code during the lookup; a change is also refused once that link's destination was replaced.
export function shortLinkTools(runtime: Runtime, caller: McpCaller) {
  const run = <T>(
    operation: string,
    decide: (context: OperationContext) => Promise<T>,
    about?: DocumentName,
  ) => runOperation(runtime, `mcp.${operation}`, caller, decide, about)
  const runOn = async <T>(
    operation: string,
    code: string,
    decide: (context: OperationContext, link: ShortLinkState) => Promise<T>,
    newTarget?: string,
  ) => {
    // First, before anything else is awaited: the code names the link it held on arrival.
    const link = await arrivalShortLink(runtime.env.DB, code)
    const about = newTarget === undefined ? undefined : await targetDocument(runtime.config, newTarget)
    return run(operation, (context) => decide(context, link), about)
  }
  return [
    tool(
      'create_short_link',
      'Create a public short URL. An instance share URL can be used only by its artefact’s Managers. Anyone with the code follows it, so get explicit approval before creating one. Omit code to generate it.',
      z.strictObject({ target, code: code.optional() }),
      async (input) =>
        withoutId(
          await run(
            'create_short_link',
            ({ actor }) => createShortLink(runtime, actor, input),
            await targetDocument(runtime.config, input.target),
          ),
        ),
    ),
    tool(
      'update_short_link',
      'Point a short code at a new target, keeping its code and visit history. A share URL requires Manager access to its artefact. Get explicit approval first.',
      z.strictObject({ code, target }),
      async (input) =>
        withoutId(
          await runOn(
            'update_short_link',
            input.code,
            ({ actor }, link) => updateShortLink(runtime, actor, input, link),
            input.target,
          ),
        ),
    ),
    tool(
      'delete_short_link',
      'Delete a short code and its visit history; the code becomes free again. Get the user’s explicit approval first.',
      z.strictObject({ code }),
      async (input) => {
        await runOn('delete_short_link', input.code, ({ actor }, link) =>
          deleteShortLink(runtime, actor, input.code, link),
        )
        return {}
      },
    ),
    tool(
      'list_short_links',
      'List the short links you can manage, in code order, with their targets, creator and visit totals. Query matches part of a code or external target. Use nextCursor with the same query.',
      z.strictObject({ query: z.string().max(maxShortLinkQuery).optional(), cursor }),
      async (input) => {
        const page = await run('list_short_links', ({ actor }) =>
          listShortLinks(runtime, actor, input.query, input.cursor),
        )
        return { ...page, shortLinks: page.shortLinks.map(withoutId) }
      },
      true,
    ),
    tool(
      'get_short_link_stats',
      'Show a short link’s visit totals and its visits per day, country and referrer host over the last UTC days. Visits minus nonBotVisits are bots and link previews.',
      z.strictObject({ code, days: z.int().min(1).max(maxStatsDays).optional() }),
      async (input) =>
        withoutId(
          await runOn('get_short_link_stats', input.code, ({ actor }, { id }) =>
            shortLinkStats(runtime, actor, input.code, input.days, id),
          ),
        ),
      true,
    ),
    tool(
      'list_short_link_visits',
      'Export stored visits (time in milliseconds, country, referrer host, bot flag, browser family) in time order, for one code or all, optionally from a time. Use nextCursor with the same filters for more.',
      z.strictObject({ code: code.optional(), since: z.int().nonnegative().optional(), cursor }),
      (input) =>
        input.code === undefined
          ? run('list_short_link_visits', ({ actor }) => listShortLinkVisits(runtime, actor, input))
          : runOn('list_short_link_visits', input.code, ({ actor }, { id }) =>
              listShortLinkVisits(runtime, actor, input, id),
            ),
      true,
    ),
  ]
}
