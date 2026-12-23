import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { activeMember, type Member } from '../../core'
import { setAudience } from '../../core/artefacts'
import { McpCredentialRevoked } from '../../core/mcp-authority'
import type { OperationCaller } from '../../core/operation'
import { delegatedAudienceTools } from './audience'
import { listArtefactsTool, listGroupsTool } from './catalogue'
import { commentTools } from './comments'
import {
  contextualAudienceTool,
  contextualDescriptions,
  contextualGroupsTool,
  publicationTools,
} from './contextual'
import { inheritedDescriptions } from './inherited'
import { notesTools } from './notes'
import { redirectsTool } from './redirects'
import { revisionTools } from './revisions'
import { audienceFields, cursor, slug, tag } from './schemas'
import { settingsTools } from './settings'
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
      : {
          tools:
            runtime.config.contractVersion === '1'
              ? operationTools(runtime, caller, ctx)
              : contextualTools(runtime, caller, ctx),
          allowed: () => true,
        }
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

// The tools of delegated mode under contract version 1: every call is one operation. Standalone shares all
// but the audience tools, whose references and presentations only an application's groups have.
function operationTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  return [
    listArtefactsTool(runtime, caller, cursor, tag),
    ...commentTools(runtime, caller),
    ...revisionTools(runtime, caller, ctx),
    ...notesTools(runtime, caller, ctx),
    ...settingsTools(runtime, caller),
    ...shareLinkTools(runtime, caller),
    ...delegatedAudienceTools(runtime, caller),
    redirectsTool(runtime, caller),
    ...(runtime.config.shortOrigin ? shortLinkTools(runtime, caller) : []),
  ]
}

// The same under a contextual version. Its own tools replace those that create, or that describe or search
// groups in the context of a document. The others keep their schema, with what an opening needs. Version 3
// describes in its own words what an inherited rank changes.
function contextualTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  const own = [
    ...publicationTools(runtime, caller, ctx),
    contextualAudienceTool(runtime, caller),
    contextualGroupsTool(runtime, caller),
  ]
  const replaced = new Set(own.map(({ definition }) => definition.name))
  const shared = operationTools(runtime, caller, ctx).filter(
    ({ definition }) => !replaced.has(definition.name),
  )
  const descriptions =
    runtime.config.contractVersion === '3'
      ? { ...contextualDescriptions, ...inheritedDescriptions }
      : contextualDescriptions
  return [...own, ...shared].map(({ definition, call }) => {
    const description = descriptions[definition.name] ?? definition.description
    return { definition: { ...definition, description }, call }
  })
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
  const [visibilityTool, tagsTool, renameTool, deleteTool] = settingsTools(runtime, caller)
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
    visibilityTool,
    tool(
      'set_audience',
      'Change internal access or replace group grants without publishing a revision. Requires Manager access. Omitted values are unchanged. Share links and visibility are unchanged. Returns the resulting internal access and grants.',
      z.strictObject({ slug, ...audienceFields }),
      async ({ slug, internalAccess, groups }) => {
        const audience = await setAudience(runtime, member, slug, { internalAccess, groups })
        return { internalAccess: audience.internalAccess, groups: audience.groups }
      },
    ),
    tagsTool,
    ...shareLinkTools(runtime, caller),
    renameTool,
    deleteTool,
    redirectsTool(runtime, caller),
    ...(config.shortOrigin ? shortLinkTools(runtime, caller) : []),
  ]
  const external = member.affiliation === 'external'
  return {
    tools,
    allowed: (name: string) => !external || commentNames.has(name) || Object.hasOwn(externalTools, name),
  }
}
