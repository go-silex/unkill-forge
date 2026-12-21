import { z } from 'zod'
import type { Runtime } from '../../config'
import { deleteArtefact, renameArtefact, setArtefactTags, setVisibility } from '../../core/artefacts'
import { type OperationContext, runOperation } from '../../core/operation'
import type { McpCaller } from './index'
import { slug, tags } from './schemas'
import { tool } from './tool'

// Document settings outside combined audience changes (#353). Each call is one operation: a fresh
// lookup in delegated mode, whose actor decides the call and its guarded write.
export function settingsTools(runtime: Runtime, caller: McpCaller) {
  const run = <T>(operation: string, decide: (context: OperationContext) => Promise<T>) =>
    runOperation(runtime, `mcp.${operation}`, caller, decide)
  return [
    tool(
      'set_visibility',
      'Change canonical visibility without publishing a revision. Private uses the artefact audience; public lets everyone read. This does not change the audience or share links. Report the resulting visibility.',
      z.strictObject({ slug, visibility: z.enum(['private', 'public']) }),
      (input) =>
        run('set_visibility', ({ actor }) => setVisibility(runtime, actor, input.slug, input.visibility)),
    ),
    tool(
      'set_artefact_tags',
      'Replace the tags of a live artefact without creating a file revision. Requires Editor access. An empty array clears tags. Tags on public artefacts are visible in the public gallery.',
      z.strictObject({ slug, tags }),
      (input) =>
        run('set_artefact_tags', ({ actor }) => setArtefactTags(runtime, actor, input.slug, input.tags)),
    ),
    tool(
      'rename_artefact',
      'Move an artefact to an available slug. Old canonical and share links redirect to the new slug. Tell the user the new URL.',
      z.strictObject({ slug: slug.max(64), newSlug: slug.max(64) }),
      (input) =>
        run('rename_artefact', ({ actor }) => renameArtefact(runtime, actor, input.slug, input.newSlug)),
    ),
    tool(
      'delete_artefact',
      'Hide an artefact immediately from canonical and share URLs. Its slug stays reserved and an administrator can restore it for 30 days.',
      z.strictObject({ slug: slug.max(64) }),
      (input) => run('delete_artefact', ({ actor }) => deleteArtefact(runtime, actor, input.slug)),
    ),
  ]
}
