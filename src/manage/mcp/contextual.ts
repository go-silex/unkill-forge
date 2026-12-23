import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { arrivalId } from '../../core/artefact-head'
import { prepareInContext, publishInContext } from '../../core/contextual-publication'
import { setDelegatedAudience } from '../../core/delegated-audience'
import { type ContextualOperation, runContextualOperation } from '../../core/operation'
import { MAX_ARTEFACT_FILES } from '../../settings'
import type { McpCaller } from '.'
import { checkBatch, checkContent, revisionContent, uploadBatch } from './revisions'
import { groupReferences, path, slug, tags } from './schemas'
import { documentOperation } from './settings'
import { tool } from './tool'

// The core refuses a list, whatever it holds, with its own reason: a target is exactly one context.
const context = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe(
    'The one context reference the person chose, unchanged. Always pass their choice; a list is refused. Omit it only when they chose none: Forge then keeps the context of the uploads, or takes the only unit they may create in. A revision keeps its own. A refusal lists the choices in contexts.',
  )

// Publication under contract version 2, by a slug that may name an artefact or be free. Each call is one
// operation, on the artefact the slug named on arrival; the core alone decides between a revision and a
// new artefact, its context and its audience.
export function publicationTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  const run = async <T>(
    operation: string,
    slug: string,
    decide: (context: ContextualOperation, expectedId: string) => Promise<T>,
  ) => {
    const expectedId = await arrivalId(runtime.env.DB, slug)
    return runContextualOperation(runtime, `mcp.${operation}`, null, caller, (context) =>
      decide(context, expectedId),
    )
  }
  const { maxBlobWritesPerCall } = runtime.config
  return [
    tool(
      'publish',
      'Create an artefact in one context or, with mode, publish a revision of one you can edit, with inline content or stored upload IDs. A revision keeps the context, visibility and groups. A new artefact is private by default with no groups. Its internal access is Editor, for that context only, if the person both receives its internal documents and may open documents to it internally; otherwise none. Report the URL, revision, context and audience returned.',
      z.strictObject({
        slug,
        context,
        ...revisionContent,
        tags: tags.optional(),
        audience: z
          .strictObject({
            visibility: z.enum(['private', 'public']).optional(),
            internalAccess: z.enum(internalAccessValues).optional(),
            groups: groupReferences
              .max(maxGroupGrants)
              .optional()
              .describe('Groups to open the artefact to, by reference. External groups are Reader only.'),
          })
          .optional()
          .describe(
            'Separate from the context. For a new artefact, a field left out keeps its default. With a revision, only a Manager may name internalAccess, alone, and only to lower it.',
          ),
        mode: z
          .enum(['merge', 'replace'])
          .optional()
          .describe(
            'Pass it only to revise an existing artefact: merge keeps omitted paths, replace drops them.',
          ),
        delete: z.array(path).max(MAX_ARTEFACT_FILES).optional(),
        expectedRevision: z
          .int()
          .nonnegative()
          .optional()
          .describe('The revision you read before revising, or 0 to require a new slug'),
      }),
      (input) =>
        run('publish', input.slug, (operation, id) => publishInContext(runtime, operation, input, ctx, id)),
      false,
      checkContent,
    ),
    tool(
      'create_uploads',
      'Prepare binary or large files for publish, in the context returned: the one of a new artefact, or the one that an artefact you can edit already has. PUT each file to its single-use URL with exact Content-Length, except when alreadyStored is true, then use the uploadId and path in publish. Publication never moves them to another context. Never share upload URLs.',
      z.strictObject({ ...uploadBatch(maxBlobWritesPerCall), context }),
      (input) =>
        run('create_uploads', input.slug, (operation, id) => prepareInContext(runtime, operation, input, id)),
      false,
      checkBatch(maxBlobWritesPerCall),
    ),
  ]
}

// Until the powers to open access arrive (#348), a Manager can lower the audience but not widen it.
export function contextualAudienceTool(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return tool(
    'set_audience',
    'Lower the internal access of an artefact, or make it private, without publishing a revision. Requires Manager access. Omitted values, group grants and share links are unchanged. It cannot open an artefact to anyone new.',
    z.strictObject({
      slug,
      visibility: z.literal('private').optional(),
      internalAccess: z.enum(internalAccessValues).optional(),
    }),
    ({ slug, ...change }) =>
      run('set_audience', slug, async ({ actor }, id) => {
        if (!isDelegated(actor)) throw new Error('Contract version 2 requires delegated mode')
        const { visibility, internalAccess } = await setDelegatedAudience(
          runtime,
          actor,
          null,
          slug,
          change,
          id,
        )
        return { visibility, internalAccess }
      }),
  )
}
