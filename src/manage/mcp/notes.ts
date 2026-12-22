import { z } from 'zod'
import type { Runtime } from '../../config'
import { editNotes } from '../../core/artefacts'
import { documentRuntime } from '../../core/mcp-authority'
import { type OperationCaller, runOperation } from '../../core/operation'
import { getNotes } from '../../core/revision-notes'
import { tool } from './tool'

export const notesInput = z
  .strictObject({
    global: z.string().optional(),
    slides: z
      .array(z.strictObject({ key: z.union([z.string(), z.int().positive()]), body: z.string() }))
      .optional(),
  })
  .nullable()
  .describe(
    'Speaker notes as Markdown, or null to clear. Use stable slide keys or 1-based positions, never both.',
  )

// Each call is one operation: its actor decides the read or the revision commit.
export function notesTools(runtime: Runtime, caller: OperationCaller, ctx: ExecutionContext) {
  const slug = z.string().max(64)
  return [
    tool(
      'get_notes',
      'Read speaker notes and their head revision. Only internal members who can read the artefact may see its notes.',
      z.strictObject({ slug }),
      async ({ slug }) => {
        const on = await documentRuntime(runtime, slug)
        return runOperation(on, 'mcp.get_notes', caller, ({ actor }) => getNotes(on, actor, slug))
      },
      true,
    ),
    tool(
      'edit_notes',
      'Replace the speaker notes of the expected head in a new revision with identical files. Use null to clear the notes. Requires Editor access.',
      z.strictObject({
        slug,
        notes: notesInput,
        expectedRevision: z.int().positive(),
        message: z.string().max(1_000).optional(),
      }),
      async (input) => {
        const on = await documentRuntime(runtime, input.slug)
        return runOperation(on, 'mcp.edit_notes', caller, ({ actor }) => editNotes(on, actor, input, ctx))
      },
    ),
  ]
}
