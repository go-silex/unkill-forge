import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import {
  checkPublishArrayLengths,
  editFile,
  getArtefact,
  listRevisions,
  publish,
  readFile,
  restoreRevision,
} from '../../core/artefacts'
import { type OperationContext, runOperation } from '../../core/operation'
import { checkUploadCount, createUploads } from '../../core/uploads'
import { MAX_ARTEFACT_FILES } from '../../settings'
import type { McpCaller } from '.'
import { notesInput } from './notes'
import {
  audienceFields,
  cursor,
  inlineFile,
  path,
  revision,
  slug,
  tags,
  uploadFile,
  uploadRequest,
} from './schemas'
import { documentOperation } from './settings'
import { tool } from './tool'

// The content of a revision and the files of an upload batch, the same whether or not the document exists.
export const revisionContent = {
  title: z.string().max(200).optional(),
  files: z.array(z.union([inlineFile, uploadFile])).max(MAX_ARTEFACT_FILES),
  message: z.string().max(1_000).optional(),
  notes: notesInput.optional(),
}
export function checkContent(args: unknown) {
  if (typeof args === 'object' && args !== null) checkPublishArrayLengths(args)
}
export const uploadBatch = (limit: number) => ({
  slug: slug.max(64),
  files: z.array(uploadRequest).min(1).max(limit),
})
export const checkBatch = (limit: number) => (args: unknown) => {
  if (typeof args === 'object' && args !== null) checkUploadCount(args, limit)
}

// Revision operations and ordinary reads (#336). Each call is one operation: a fresh lookup in
// delegated mode, whose actor alone decides the call; no decision outlives it.
export function revisionTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  const { config } = runtime
  const run = <T>(operation: string, slug: string, decide: (context: OperationContext) => Promise<T>) =>
    runOperation(runtime, `mcp.${operation}`, caller, decide, { slug })
  // A new revision goes only to the document, or the vacancy, its slug named on arrival.
  const commit = documentOperation(runtime, caller)
  return [
    tool(
      'get_artefact',
      'Inspect the head, owner, your access, tags, files and entry URL. Internal members also see whether the head has speaker notes. Managers see internal access, group grants (including status and bindings) and keyless share-link metadata. Keep the revision for conditional writes.',
      z.strictObject({ slug, cursor }),
      (input) =>
        run('get_artefact', input.slug, (context) =>
          getArtefact(runtime, context, input.slug, input.cursor, ctx),
        ),
      true,
    ),
    tool(
      'read_file',
      'Read a text slice at the head or a specific revision without changing it. Use the returned revision for edits, and tell the user if only metadata was available.',
      z.strictObject({
        slug,
        path,
        revision: revision.optional(),
        offset: z.int().nonnegative().optional(),
        limit: z.int().positive().optional().describe('Defaults to 40,000 characters, capped at 100,000'),
      }),
      (input) =>
        run('read_file', input.slug, ({ actor }) =>
          readFile(runtime, actor, input.slug, input.path, input.revision, input.offset, input.limit),
        ),
      true,
    ),
    tool(
      'publish',
      'Create or publish a revision with inline content or stored upload IDs. New artefacts are private with internal Editor access and no group grants by default. Only Managers may change an existing audience in the revision commit; visibility and share links are unchanged. Merge keeps omitted paths; replace drops them. Omit notes to keep the head’s notes or pass null to clear them. Use expectedRevision to protect the head. Report the entry URL and revision.',
      z.strictObject({
        slug,
        title: revisionContent.title,
        tags: tags.optional().describe('Omit to preserve tags; [] clears them; up to 10 distinct tags'),
        audience: z.strictObject(audienceFields).optional(),
        files: revisionContent.files,
        mode: z.enum(['merge', 'replace']),
        delete: z.array(path).max(MAX_ARTEFACT_FILES).optional(),
        expectedRevision: z.int().nonnegative().optional().describe('Use 0 to require a new slug'),
        message: revisionContent.message,
        notes: revisionContent.notes,
      }),
      (input) => commit('publish', input.slug, ({ actor }, id) => publish(runtime, actor, input, ctx, id)),
      false,
      checkContent,
    ),
    tool(
      'create_uploads',
      'Prepare binary or large files for a publish. PUT each file to its single-use URL with exact Content-Length. Skip PUT only when alreadyStored is true: Forge found the hash in a live artefact you can read. Use the uploadId and path in publish. Never share upload URLs.',
      z.strictObject(uploadBatch(config.maxBlobWritesPerCall)),
      (input) =>
        run('create_uploads', input.slug, ({ actor }) => {
          // Standalone capabilities also carry the local member's generation.
          const issuer = isDelegated(actor) ? actor : caller.member
          if (!issuer) throw new Error('A standalone upload is issued by its local member')
          return createUploads(runtime, issuer, input)
        }),
      false,
      checkBatch(config.maxBlobWritesPerCall),
    ),
    tool(
      'edit_file',
      'Replace literal text in a file and publish a new revision. Read the file first and pass its revision. Use replaceAll only when every match should change. On conflict, read again before editing. Tell the user the new revision.',
      z.strictObject({
        slug,
        path,
        oldText: z.string(),
        newText: z.string(),
        expectedRevision: revision,
        replaceAll: z.boolean().optional(),
      }),
      (input) => commit('edit_file', input.slug, ({ actor }, id) => editFile(runtime, actor, input, ctx, id)),
    ),
    tool(
      'list_revisions',
      'List retained revisions newest first, with author, date and message. Use nextCursor for more and the revision number to restore.',
      z.strictObject({ slug: slug.max(64), cursor: cursor.unwrap().max(4096).optional() }),
      (input) =>
        run('list_revisions', input.slug, ({ actor }) =>
          listRevisions(runtime, actor, input.slug, input.cursor),
        ),
      true,
    ),
    tool(
      'restore_revision',
      'Publish the files and speaker notes from a retained revision as a new revision, keeping the artefact slug and visibility. Tell the user the new revision number.',
      z.strictObject({ slug: slug.max(64), revision }),
      (input) =>
        commit('restore_revision', input.slug, ({ actor }, id) =>
          restoreRevision(runtime, actor, input.slug, input.revision, ctx, id),
        ),
    ),
  ]
}
