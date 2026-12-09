import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import {
  checkPublishArrayLengths,
  createShareLink,
  deleteArtefact,
  editFile,
  getArtefact,
  getShareLink,
  listRevisions,
  listShareLinks,
  publish,
  readFile,
  redirectBatchLimit,
  renameArtefact,
  restoreRevision,
  revokeShareLink,
  setArtefactTags,
  setAudience,
  setRedirects,
  setVisibility,
} from '../../core/artefacts'
import { maxRedirectPrefix } from '../../core/read-path'
import { shareKeyMax, shareKeyMin } from '../../core/share-keys'
import { shareLinkStats } from '../../core/share-link-stats'
import { checkUploadCount, createUploads } from '../../core/uploads'
import { maxStatsDays } from '../../core/visits'
import { MAX_ARTEFACT_FILES } from '../../settings'
import { catalogueTools } from './catalogue'
import { commentTools } from './comments'
import { notesInput, notesTools } from './notes'
import { shortLinkTools } from './short-links'
import { result, tool } from './tool'
import { prepareMcpRequest, serveMcp } from './transport'

const slug = z.string().describe('1–64 lowercase letters, digits or internal hyphens')
const tag = z.string().describe('1–32 lowercase letters, digits or internal hyphens')
const tags = z.array(tag).describe('Up to 10 distinct tags; duplicates are ignored and [] clears them')
const audienceFields = {
  internalAccess: z.enum(internalAccessValues).optional(),
  groups: z
    .array(z.strictObject({ group: slug.max(64), access: z.enum(artefactAccessValues) }))
    .max(maxGroupGrants)
    .optional()
    .describe(
      'Replace all group grants by group slug; omit to keep them or pass [] to clear them. External groups are Reader only.',
    ),
}
const path = z.string().describe('Relative POSIX file path; no hidden or empty segments')
const cursor = z.string().optional().describe('Cursor from the previous page')
const revision = z.int().positive()
const inlineFile = z.strictObject({
  path,
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).optional().describe('Defaults to utf8'),
})
const uploadFile = z.strictObject({ path, uploadId: z.uuid() })
const uploadRequest = z.strictObject({
  path: path.max(1024),
  size: z.int().nonnegative(),
  sha256: z
    .string()
    .length(64)
    .regex(/^[a-f0-9]+$/),
  contentType: z
    .string()
    .max(255)
    .pipe(
      z
        .string()
        .regex(
          /^[!#$%&'*+.^_`|~\w-]+\/[!#$%&'*+.^_`|~\w-]+(?:[ \t]*;[ \t]*[!#$%&'*+.^_`|~\w-]+=(?:[!#$%&'*+.^_`|~\w-]+|"(?:[\t !#-[\]-~]|\\[\t -~])*"))*$/,
        ),
    )
    .optional(),
})
const externalTools = {
  whoami: true,
  list_artefacts: true,
  get_artefact: true,
  read_file: true,
  list_revisions: true,
}

export async function handleMcp(
  request: Request,
  runtime: Runtime,
  member: Member & { generation: number },
  ctx: ExecutionContext,
): Promise<Response> {
  const { config } = runtime
  const prepared = await prepareMcpRequest(request, config)
  if (prepared instanceof Response) return prepared
  const { server } = prepared
  const comments = commentTools(runtime.env.DB, member.id)
  const tools = [
    tool(
      'whoami',
      'Show the authenticated Forge member, their current role and affiliation, and the instance URLs.',
      z.strictObject({}),
      () => {
        const { id, name, kind, role, affiliation } = member
        return {
          member: { id, name, kind, role, affiliation },
          readUrl: config.readOrigin,
          manageUrl: config.manageOrigin,
        }
      },
      true,
    ),
    ...catalogueTools(runtime, member, cursor, tag),
    ...comments,
    tool(
      'get_artefact',
      'Inspect the head, owner, your access, tags, files and entry URL. Internal members also see whether the head has speaker notes. Managers see internal access, group grants and keyless share-link metadata. Keep the revision for conditional writes.',
      z.strictObject({ slug, cursor }),
      (input) => getArtefact(runtime, member, input.slug, input.cursor, ctx),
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
      (input) => readFile(runtime, member, input.slug, input.path, input.revision, input.offset, input.limit),
      true,
    ),
    tool(
      'publish',
      'Create or publish a revision with inline content or stored upload IDs. New artefacts are private with internal Editor access and no group grants by default. Only Managers may change an existing audience in the revision commit; visibility and share links are unchanged. Merge keeps omitted paths; replace drops them. Omit notes to keep the head’s notes or pass null to clear them. Use expectedRevision to protect the head. Report the entry URL and revision.',
      z.strictObject({
        slug,
        title: z.string().max(200).optional(),
        tags: tags.optional().describe('Omit to preserve tags; [] clears them; up to 10 distinct tags'),
        audience: z.strictObject(audienceFields).optional(),
        files: z.array(z.union([inlineFile, uploadFile])).max(MAX_ARTEFACT_FILES),
        mode: z.enum(['merge', 'replace']),
        delete: z.array(path).max(MAX_ARTEFACT_FILES).optional(),
        expectedRevision: z.int().nonnegative().optional().describe('Use 0 to require a new slug'),
        message: z.string().max(1_000).optional(),
        notes: notesInput.optional(),
      }),
      (input) => publish(runtime, member, input, ctx),
      false,
      (args) => {
        if (typeof args === 'object' && args !== null) checkPublishArrayLengths(args)
      },
    ),
    tool(
      'create_uploads',
      'Prepare binary or large files for a publish. PUT each file to its single-use URL with exact Content-Length. Skip PUT only when alreadyStored is true: Forge found the hash in a live artefact you can read. Use the uploadId and path in publish. Never share upload URLs.',
      z.strictObject({
        slug: slug.max(64),
        files: z.array(uploadRequest).min(1).max(config.maxBlobWritesPerCall),
      }),
      (input) => createUploads(runtime, member, input),
      false,
      (args) => {
        if (typeof args === 'object' && args !== null) checkUploadCount(args, config.maxBlobWritesPerCall)
      },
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
      (input) => editFile(runtime, member, input, ctx),
    ),
    tool(
      'set_visibility',
      'Change canonical visibility without publishing a revision. Private uses the artefact audience; public lets everyone read. This does not change the audience or share links. Report the resulting visibility.',
      z.strictObject({ slug, visibility: z.enum(['private', 'public']) }),
      (input) => setVisibility(runtime, member, input.slug, input.visibility),
    ),
    tool(
      'set_audience',
      'Change internal access or replace group grants without publishing a revision. Requires Manager access. Omitted values are unchanged. Share links and visibility are unchanged. Returns the resulting internal access and grants.',
      z.strictObject({ slug, ...audienceFields }),
      async ({ slug, internalAccess, groups }) => {
        const audience = await setAudience(runtime, member, slug, { internalAccess, groups })
        return { internalAccess: audience.internalAccess, groups: audience.groups }
      },
    ),
    tool(
      'set_artefact_tags',
      'Replace the tags of a live artefact without creating a file revision. Requires Editor access. An empty array clears tags. Tags on public artefacts are visible in the public gallery.',
      z.strictObject({ slug, tags }),
      (input) => setArtefactTags(runtime, member, input.slug, input.tags),
    ),
    tool(
      'create_share_link',
      'Create a bearer URL that anyone can use until revoked, even for a private artefact. Share the URL only with its intended recipients. Only admins may supply their own key.',
      z.strictObject({
        slug: slug.max(64),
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
      z.strictObject({ slug: slug.max(64) }),
      (input) => listShareLinks(runtime, member, input.slug),
      true,
    ),
    tool(
      'get_share_link_stats',
      'Show an active share link’s visit totals and its visits per day, country and referrer host over the last UTC days, without its key. Page views and downloads each count; visits minus nonBotVisits are bots and link previews.',
      z.strictObject({ slug: slug.max(64), id: z.uuid(), days: z.int().min(1).max(maxStatsDays).optional() }),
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
    tool(
      'list_revisions',
      'List retained revisions newest first, with author, date and message. Use nextCursor for more and the revision number to restore.',
      z.strictObject({ slug: slug.max(64), cursor: cursor.unwrap().max(4096).optional() }),
      (input) => listRevisions(runtime, member, input.slug, input.cursor),
      true,
    ),
    tool(
      'restore_revision',
      'Publish the files and speaker notes from a retained revision as a new revision, keeping the artefact slug and visibility. Tell the user the new revision number.',
      z.strictObject({ slug: slug.max(64), revision }),
      (input) => restoreRevision(runtime, member, input.slug, input.revision, ctx),
    ),
    ...notesTools(runtime, member, ctx),
    tool(
      'rename_artefact',
      'Move an artefact to an available slug. Old canonical and share links redirect to the new slug. Tell the user the new URL.',
      z.strictObject({ slug: slug.max(64), newSlug: slug.max(64) }),
      (input) => renameArtefact(runtime, member, input.slug, input.newSlug),
    ),
    tool(
      'delete_artefact',
      'Hide an artefact immediately from canonical and share URLs. Its slug stays reserved and an administrator can restore it for 30 days.',
      z.strictObject({ slug: slug.max(64) }),
      (input) => deleteArtefact(runtime, member, input.slug),
    ),
    tool(
      'set_redirects',
      'Add or remove path-prefix redirects as an administrator. Targets must be live artefacts in the same namespace. Use URL-encoded canonical paths. Share prefixes only move slugs, never keys.',
      z.strictObject({
        add: z
          .array(
            z.strictObject({
              fromPrefix: z.string().max(maxRedirectPrefix),
              toPrefix: z.string().max(maxRedirectPrefix),
            }),
          )
          .max(redirectBatchLimit),
        remove: z.array(z.string().max(maxRedirectPrefix)).max(redirectBatchLimit),
      }),
      (input) => setRedirects(runtime, member, input),
    ),
    ...(config.shortOrigin ? shortLinkTools(runtime, member) : []),
  ]
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map((tool) => tool.definition) }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const entry = tools.find((tool) => tool.definition.name === params.name)
    if (!entry) return result({ error: 'invalid_input', message: 'Unknown Forge tool' }, true)
    const external = member.affiliation === 'external'
    if (external && !comments.includes(entry) && !Object.hasOwn(externalTools, params.name)) {
      return result({ error: 'forbidden', message: 'This tool requires internal membership' }, true)
    }
    return entry.call(params.arguments)
  })
  return serveMcp(request, prepared)
}
