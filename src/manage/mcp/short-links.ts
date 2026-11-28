import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
import {
  createShortLink,
  deleteShortLink,
  listShortLinks,
  listShortLinkVisits,
  maxShortLinkQuery,
  shortLinkStats,
  updateShortLink,
} from '../../core/short-links'
import { maxStatsDays } from '../../core/visits'
import { tool } from './tool'

const code = z.string().min(1).max(64)
const target = z.string().min(1).max(4096)
const cursor = z.string().max(4096).optional()

// The row ID binds Manage forms; agents address short links by code.
function withoutId<T extends { id: string }>({ id: _id, ...link }: T) {
  return link
}

export function shortLinkTools(runtime: Runtime, member: Member) {
  return [
    tool(
      'create_short_link',
      'Create a public short URL for an external http(s) URL or a share URL of this instance; omit code to generate one. Anyone with the code follows it, so get the user’s explicit approval first. Tell the user the short URL.',
      z.strictObject({ target, code: code.optional() }),
      async (input) => withoutId(await createShortLink(runtime, member, input)),
    ),
    tool(
      'update_short_link',
      'Point an existing short code at a new target, keeping its code and visit history. Get the user’s explicit approval first, then tell them the new target.',
      z.strictObject({ code, target }),
      async (input) => withoutId(await updateShortLink(runtime, member, input)),
    ),
    tool(
      'delete_short_link',
      'Delete a short code and its visit history; the code becomes free again. Get the user’s explicit approval first.',
      z.strictObject({ code }),
      async (input) => {
        await deleteShortLink(runtime, member, input.code)
        return {}
      },
    ),
    tool(
      'list_short_links',
      'List short links in code order with their targets, creator and visit totals; query matches part of a code or external target. Use nextCursor with the same query for more.',
      z.strictObject({ query: z.string().max(maxShortLinkQuery).optional(), cursor }),
      async (input) => {
        const page = await listShortLinks(runtime, member, input.query, input.cursor)
        return { ...page, shortLinks: page.shortLinks.map(withoutId) }
      },
      true,
    ),
    tool(
      'get_short_link_stats',
      'Show a short link’s visit totals and its visits per day, country and referrer host over the last UTC days. Visits minus nonBotVisits are bots and link previews.',
      z.strictObject({ code, days: z.int().min(1).max(maxStatsDays).optional() }),
      async (input) => withoutId(await shortLinkStats(runtime, member, input.code, input.days)),
      true,
    ),
    tool(
      'list_short_link_visits',
      'Export stored visits (time in milliseconds, country, referrer host, bot flag, browser family) in time order, for one code or all, optionally from a time. Use nextCursor with the same filters for more.',
      z.strictObject({ code: code.optional(), since: z.int().nonnegative().optional(), cursor }),
      (input) => listShortLinkVisits(runtime, member, input),
      true,
    ),
  ]
}
