import { z } from 'zod'
import type { Runtime } from '../../config'
import { internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { createArtefact, prepareCreation } from '../../core/contextual-creation'
import { type ContextualOperation, runContextualOperation } from '../../core/operation'
import type { McpCaller } from '.'
import { checkBatch, checkContent, revisionContent, uploadBatch } from './revisions'
import { groupReferences, slug, tags } from './schemas'
import { tool } from './tool'

// The core refuses a list, whatever it holds, with its own reason: a target is exactly one context.
const context = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe(
    'The one context reference the person chose, unchanged. Always pass their choice; a list is refused. Omit it only when they chose none: Forge then keeps the context of the uploads, or takes the only unit they may create in. A refusal lists the choices in contexts.',
  )

// Creating documents under contract version 2, the only tools it has until the document rules by context
// arrive. Each call is one operation; the core alone decides the context and the audience.
export function creationTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  const run = <T>(operation: string, decide: (context: ContextualOperation) => Promise<T>) =>
    runContextualOperation(runtime, `mcp.${operation}`, null, caller, decide)
  const { maxBlobWritesPerCall } = runtime.config
  return [
    tool(
      'publish',
      'Create an artefact in one context, with inline content or stored upload IDs. It never changes an existing artefact. By default it is private with no groups. Internal access is Editor, for that context only, if the person both receives its internal documents and may open documents to it internally; otherwise none. Report the URL, revision, context and audience returned.',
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
          .describe('Separate from the context. A field left out keeps its default.'),
        expectedRevision: z.literal(0).optional().describe('Only 0: the slug must be new'),
      }),
      ({ expectedRevision: _, ...input }) =>
        run('publish', (operation) => createArtefact(runtime, operation, input, ctx)),
      false,
      checkContent,
    ),
    tool(
      'create_uploads',
      'Prepare binary or large files for the creation of an artefact, in the context returned. PUT each file to its single-use URL with exact Content-Length, then use the uploadId and path in publish. Publication never moves them to another context. Never share upload URLs.',
      z.strictObject({ ...uploadBatch(maxBlobWritesPerCall), context }),
      (input) => run('create_uploads', (operation) => prepareCreation(runtime, operation, input)),
      false,
      checkBatch(maxBlobWritesPerCall),
    ),
  ]
}
