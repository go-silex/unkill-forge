import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
import { listArtefacts } from '../../core/artefacts'
import { catalogueQueryLimit } from '../../core/catalogue-search'
import { listGroups } from '../../core/groups'
import { tool } from './tool'

export function catalogueTools(
  runtime: Runtime,
  member: Member,
  cursor: z.ZodOptional<z.ZodString>,
  tag: z.ZodString,
) {
  return [
    tool(
      'list_artefacts',
      'Find readable artefacts by slug, display title or tag. Search ignores case, surrounding whitespace and emoji presentation selectors. All exact tags and the group grant must match. Results include the owner and your access. Use nextCursor with the same filters, even when a page is empty.',
      z.strictObject({
        query: z.string().max(catalogueQueryLimit).optional(),
        tag: tag.optional(),
        tags: z.array(tag).optional().describe('Up to 10 distinct exact tags including tag, in any order'),
        group: z
          .string()
          .optional()
          .describe('Slug of a group visible to you with a direct grant on the artefact'),
        cursor,
      }),
      (input) => listArtefacts(runtime, member, input),
      true,
    ),
    tool(
      'list_groups',
      'List group slugs, names, affiliations and sources in slug order. Internal members only. Use nextCursor with the same query for more. Manage group membership in the browser.',
      z.strictObject({ query: z.string().max(100).optional(), cursor }),
      (input) => listGroups(runtime.env.DB, member.id, input),
      true,
    ),
  ]
}
