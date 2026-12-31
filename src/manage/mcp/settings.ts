import { z } from 'zod'
import type { Runtime } from '../../config'
import {
  deleteArtefact,
  renameArtefact,
  setArtefactArchived,
  setArtefactTags,
  setArtefactTitle,
  setVisibility,
} from '../../core/artefacts'
import { type OperationCaller, type OperationContext, runDocumentOperation } from '../../core/operation'
import type { McpCaller } from './index'
import { slug, tags, title } from './schemas'
import { tool, unlisted } from './tool'

// One call on the document its slug named on arrival, never one that took the slug during the lookup.
export function documentOperation(runtime: Runtime, caller: OperationCaller) {
  return <T>(
    operation: string,
    target: string,
    decide: (context: OperationContext, expectedId: string) => Promise<T>,
  ) => runDocumentOperation(runtime, `mcp.${operation}`, caller, target, decide)
}

// Document settings outside combined audience changes (#353). Each call is one operation: a fresh
// lookup in delegated mode, whose actor decides the call and its guarded write.
export function settingsTools(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return [
    tool(
      'set_visibility',
      'Change canonical visibility without publishing a revision. Private uses the artefact audience; public lets everyone read. This does not change the audience or share links. Report the resulting visibility.',
      z.strictObject({
        slug,
        visibility: z.enum(['private', 'public']),
        // Contract version 3 refuses a collective level in the core, once the caller's rank is known.
        ...(runtime.config.contractVersion === '3' && {
          internalAccess: z.unknown().optional().meta(unlisted),
        }),
      }),
      (input) =>
        run('set_visibility', input.slug, ({ actor }, id) =>
          setVisibility(runtime, actor, input.slug, input.visibility, id, input.internalAccess),
        ),
    ),
    tool(
      'set_artefact_title',
      'Change the title of a live artefact without creating a file revision. Requires Editor access. The address, versions, readers, links and published files stay the same. Pass id and, as expectedUpdatedAt, updatedAt from get_artefact; if the artefact changed since, the call is refused: read it again and check the title.',
      z.strictObject({ slug, id: z.uuid(), title, expectedUpdatedAt: z.int().nonnegative() }),
      (input) =>
        run('set_artefact_title', input.slug, ({ actor }, id) =>
          setArtefactTitle(
            runtime,
            actor,
            input.slug,
            input.title,
            { id: input.id, updatedAt: input.expectedUpdatedAt },
            id,
          ),
        ),
    ),
    tool(
      'set_artefact_tags',
      'Replace the tags of a live artefact without creating a file revision. Requires Editor access. An empty array clears tags. Tags on public artefacts are visible in the public gallery.',
      z.strictObject({ slug, tags }),
      (input) =>
        run('set_artefact_tags', input.slug, ({ actor }, id) =>
          setArtefactTags(runtime, actor, input.slug, input.tags, id),
        ),
    ),
    tool(
      'rename_artefact',
      'Move an artefact to an available slug. Old canonical and share links redirect to the new slug. Tell the user the new URL.',
      z.strictObject({ slug: slug.max(64), newSlug: slug.max(64) }),
      (input) =>
        run('rename_artefact', input.slug, ({ actor }, id) =>
          renameArtefact(runtime, actor, input.slug, input.newSlug, id),
        ),
    ),
    tool(
      'set_artefact_archived',
      'Archive an artefact (true) or bring it back (false). Requires Manager access. An archived artefact leaves the catalogue, search and the public gallery; its address, readers, share links, comments and history keep working, and publishing does not bring it back. This does not restrict access: tell the user who can still open it. list_artefacts omits archived artefacts, so keep the slug; get_artefact shows archivedAt.',
      z.strictObject({ slug: slug.max(64), archived: z.boolean() }),
      (input) =>
        run('set_artefact_archived', input.slug, ({ actor }, id) =>
          setArtefactArchived(runtime, actor, input.slug, input.archived, id),
        ),
    ),
    tool(
      'delete_artefact',
      'Hide an artefact immediately from canonical and share URLs. Its slug stays reserved and an administrator can restore it for 30 days.',
      z.strictObject({ slug: slug.max(64) }),
      (input) =>
        run('delete_artefact', input.slug, ({ actor }, id) => deleteArtefact(runtime, actor, input.slug, id)),
    ),
  ]
}
