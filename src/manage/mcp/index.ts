import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { activeMember, type Member } from '../../core'
import {
  deleteArtefact,
  redirectBatchLimit,
  renameArtefact,
  setArtefactTags,
  setAudience,
  setRedirects,
  setVisibility,
} from '../../core/artefacts'
import { McpCredentialRevoked } from '../../core/mcp-authority'
import type { OperationCaller } from '../../core/operation'
import { maxRedirectPrefix } from '../../core/read-path'
import { listArtefactsTool, listGroupsTool } from './catalogue'
import { commentTools } from './comments'
import { notesTools } from './notes'
import { revisionTools } from './revisions'
import { audienceFields, cursor, slug, tag, tags } from './schemas'
import { shareLinkTools } from './share-links'
import { shortLinkTools } from './short-links'
import { result, tool } from './tool'
import { prepareMcpRequest, serveMcp } from './transport'

// Standalone tools that decide with the local member also need its generation.
export type McpCaller = OperationCaller & { member?: Member & { generation: number } }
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
  caller: McpCaller,
  ctx: ExecutionContext,
): Promise<Response> {
  const prepared = await prepareMcpRequest(request, runtime.config)
  if (prepared instanceof Response) return prepared
  const { server } = prepared
  const { member } = caller
  // Delegated, only operation tools exist, so no call can decide with the local member.
  const { tools, allowed } =
    runtime.config.authority.mode !== 'delegated' && member
      ? memberTools(runtime, caller, member, ctx)
      : { tools: operationTools(runtime, caller, ctx), allowed: () => true }
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map((tool) => tool.definition) }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const entry = tools.find((tool) => tool.definition.name === params.name)
    if (!entry) return result({ error: 'invalid_input', message: 'Unknown Forge tool' }, true)
    if (!allowed(params.name))
      return result({ error: 'forbidden', message: 'This tool requires internal membership' }, true)
    return entry.call(params.arguments)
  })
  return serveMcp(request, prepared)
}

// Tools whose every call is one operation, in both modes.
function operationTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  return [
    listArtefactsTool(runtime, caller, cursor, tag),
    ...commentTools(runtime, caller),
    ...revisionTools(runtime, caller, ctx),
    ...notesTools(runtime, caller, ctx),
  ]
}

function memberTools(
  runtime: Runtime,
  caller: McpCaller,
  member: Member & { generation: number },
  ctx: ExecutionContext,
) {
  const { config } = runtime
  const comments = commentTools(runtime, caller)
  const commentNames = new Set(comments.map((entry) => entry.definition.name))
  const tools = [
    tool(
      'whoami',
      'Show the authenticated Forge member, their current role and affiliation, and the instance URLs.',
      z.strictObject({}),
      async () => {
        const current = await activeMember(runtime.env.DB, member.id)
        if (!current) throw new McpCredentialRevoked()
        const { id, name, kind, role, affiliation } = current
        return {
          member: { id, name, kind, role, affiliation },
          readUrl: config.readOrigin,
          manageUrl: config.manageOrigin,
        }
      },
      true,
    ),
    listArtefactsTool(runtime, caller, cursor, tag),
    listGroupsTool(runtime, member, cursor),
    ...comments,
    ...revisionTools(runtime, caller, ctx),
    ...notesTools(runtime, caller, ctx),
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
    ...shareLinkTools(runtime, member),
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
  const external = member.affiliation === 'external'
  return {
    tools,
    allowed: (name: string) => !external || commentNames.has(name) || Object.hasOwn(externalTools, name),
  }
}
