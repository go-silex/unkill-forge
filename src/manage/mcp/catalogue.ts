import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
import { isDelegated } from '../../core/actor-projection'
import { listArtefacts } from '../../core/artefacts'
import { selectableGroup } from '../../core/catalogue-facets'
import { catalogueQueryLimit } from '../../core/catalogue-search'
import { externalGroupTypePattern, groupKindPattern, groupStatusValues } from '../../core/group-metadata'
import { listGroups } from '../../core/groups'
import { type OperationCaller, runOperation } from '../../core/operation'
import { tool } from './tool'

// One tool call is one operation (ADR-0002 §5): a fresh lookup for every call, never one per
// connection or per row.
export function listArtefactsTool(
  runtime: Runtime,
  caller: OperationCaller,
  cursor: z.ZodOptional<z.ZodString>,
  tag: z.ZodString,
) {
  return tool(
    'list_artefacts',
    'Find readable artefacts by slug, display title or tag. Search ignores case, surrounding whitespace and emoji presentation selectors. All exact tags and the group grant must match. Results include the owner and your access. Use nextCursor with the same filters, even when a page is empty.',
    z.strictObject({
      query: z.string().max(catalogueQueryLimit).optional(),
      tag: tag.optional(),
      tags: z.array(tag).optional().describe('Up to 10 distinct exact tags including tag, in any order'),
      group: z
        .string()
        .optional()
        .describe(
          'Group slug, or reference in delegated mode, visible to you with a direct grant on the artefact',
        ),
      cursor,
    }),
    (input) =>
      runOperation(runtime, 'mcp.list_artefacts', caller, async (context) =>
        listArtefacts(
          runtime,
          context.actor,
          input,
          isDelegated(context.actor) &&
            input.group !== undefined &&
            !(await selectableGroup(context, input.group)),
        ),
      ),
    true,
  )
}

export function listGroupsTool(runtime: Runtime, member: Member, cursor: z.ZodOptional<z.ZodString>) {
  return tool(
    'list_groups',
    'List groups and their external bindings in slug order. Internal members only. Defaults to active groups. Use nextCursor with the same filters for more. Manage group membership in the browser.',
    z.strictObject({
      query: z.string().max(100).optional(),
      kind: z.string().regex(groupKindPattern).optional(),
      status: z.enum([...groupStatusValues, 'all']).optional(),
      source: z.string().min(1).max(64).optional(),
      externalType: z.string().regex(externalGroupTypePattern).optional(),
      externalId: z
        .string()
        .min(1)
        .max(256)
        .refine((value) => !value.includes('\0'))
        .optional(),
      cursor,
    }),
    (input) => listGroups(runtime.env.DB, member.id, input),
    true,
  )
}
