import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
import { createShareLink, getShareLink, listShareLinks, revokeShareLink } from '../../core/artefacts'
import { shareKeyMax, shareKeyMin } from '../../core/share-keys'
import { shareLinkStats } from '../../core/share-link-stats'
import { maxStatsDays } from '../../core/visits'
import { tool } from './tool'

const slug = z.string().max(64)

export function shareLinkTools(runtime: Runtime, member: Member) {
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
      (input) => createShareLink(runtime, member, input),
    ),
    tool(
      'list_share_links',
      'List active share link IDs, labels, timestamps and visit totals without revealing bearer keys. Use an ID to copy, revoke or get statistics for a link.',
      z.strictObject({ slug }),
      (input) => listShareLinks(runtime, member, input.slug),
      true,
    ),
    tool(
      'get_share_link_stats',
      'Show an active share link’s visit totals and its visits per day, country and referrer host over the last UTC days, without its key. Page views and downloads each count; visits minus nonBotVisits are bots and link previews.',
      z.strictObject({ slug, id: z.uuid(), days: z.int().min(1).max(maxStatsDays).optional() }),
      (input) => shareLinkStats(runtime, member, input),
      true,
    ),
    tool(
      'get_share_link',
      'Reveal the full bearer URL of an active share link by ID so an intended recipient can use it.',
      z.strictObject({ id: z.uuid() }),
      (input) => getShareLink(runtime, member, input.id),
      true,
    ),
    tool(
      'revoke_share_link',
      'Disable a share link by ID without changing access at the canonical artefact URL.',
      z.strictObject({ id: z.uuid() }),
      (input) => revokeShareLink(runtime, member, input.id),
    ),
  ]
}
