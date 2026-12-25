import { z } from 'zod'
import type { Runtime } from '../../config'
import { createShareLink, getShareLink, listShareLinks, revokeShareLink } from '../../core/artefacts'
import { runOperation } from '../../core/operation'
import { shareKeyMax, shareKeyMin } from '../../core/share-keys'
import { shareLinkStats } from '../../core/share-link-stats'
import { maxStatsDays } from '../../core/visits'
import type { McpCaller } from './index'
import { documentOperation } from './settings'
import { tool } from './tool'

const slug = z.string().max(64)

// Each call is one operation (#355). A slug names the document it named on arrival; a link ID names its
// own document for life, so a call that carries only the ID needs no pin.
export function shareLinkTools(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return [
    tool(
      'create_share_link',
      'Create a bearer URL that anyone can use until revoked, even for a private artefact. Share the URL only with its intended recipients. Only admins may supply their own key.',
      z.strictObject({
        slug,
        label: z.string().max(200).optional(),
        // Core checks permission before validating even a malformed supplied key.
        key: z.unknown().optional().meta({
          type: 'string',
          minLength: shareKeyMin,
          maxLength: shareKeyMax,
          pattern: '^[A-Za-z0-9_-]+$',
        }),
      }),
      (input) =>
        run('create_share_link', input.slug, ({ actor }, id) => createShareLink(runtime, actor, input, id)),
    ),
    tool(
      'list_share_links',
      'List active share link IDs, labels, timestamps and visit totals without revealing bearer keys. Use an ID to copy, revoke or get statistics for a link.',
      z.strictObject({ slug }),
      (input) =>
        run('list_share_links', input.slug, ({ actor }, id) =>
          listShareLinks(runtime, actor, input.slug, id),
        ),
      true,
    ),
    tool(
      'get_share_link_stats',
      'Show an active share link’s visit totals and its visits per day, country and referrer host over the last UTC days, without its key. Page views and downloads each count; visits minus nonBotVisits are bots and link previews.',
      z.strictObject({ slug, id: z.uuid(), days: z.int().min(1).max(maxStatsDays).optional() }),
      (input) =>
        run('get_share_link_stats', input.slug, ({ actor }, id) => shareLinkStats(runtime, actor, input, id)),
      true,
    ),
    tool(
      'get_share_link',
      'Reveal the full bearer URL of an active share link by ID so an intended recipient can use it.',
      z.strictObject({ id: z.uuid() }),
      (input) =>
        runOperation(
          runtime,
          'mcp.get_share_link',
          caller,
          ({ actor }) => getShareLink(runtime, actor, input.id),
          { shareLink: input.id },
        ),
      true,
    ),
    tool(
      'revoke_share_link',
      'Disable a share link by ID without changing access at the canonical artefact URL.',
      z.strictObject({ id: z.uuid() }),
      (input) =>
        runOperation(
          runtime,
          'mcp.revoke_share_link',
          caller,
          ({ actor }) => revokeShareLink(runtime, actor, input.id),
          { shareLink: input.id },
        ),
    ),
  ]
}
