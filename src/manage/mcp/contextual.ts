import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { internalAccessValues } from '../../core/artefact-access'
import { ArtefactError } from '../../core/artefact-error'
import { GroupGrantWriteError, maxGroupGrants } from '../../core/artefact-grants'
import { arrivalId } from '../../core/artefact-head'
import { prepareInContext, publishInContext } from '../../core/contextual-publication'
import { setDelegatedAudience } from '../../core/delegated-audience'
import { StaleAudience } from '../../core/delegated-audience-plan'
import type { DelegatedAudience } from '../../core/delegated-audience-view'
import { discoverRecipients } from '../../core/group-query'
import { type ContextualOperation, runContextualOperation } from '../../core/operation'
import { recipientExplanation } from '../../i18n-sharing'
import { MAX_ARTEFACT_FILES } from '../../settings'
import type { McpCaller } from '.'
import { inheritedAudience } from './inherited'
import { checkBatch, checkContent, revisionContent, uploadBatch } from './revisions'
import { cursor, groupReferences, path, slug, tags } from './schemas'
import { documentOperation } from './settings'
import { tool, unlisted } from './tool'

// The core refuses a list, whatever it holds, with its own reason: a target is exactly one context.
const context = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe(
    'The one context reference the person chose, unchanged. Always pass their choice; a list is refused. Omit it only when they chose none: Forge then keeps the context of the uploads, or takes the only unit they may create in. A revision keeps its own. A refusal lists the choices in contexts.',
  )

// Contract version 3 offers no level. One that is passed, whatever it holds, reaches the core, which refuses
// the whole request once the caller's rank is known; it is never dropped.
const internalLevel = z.enum(internalAccessValues).optional()
const levelField = ({ config }: Runtime) =>
  (config.contractVersion === '3'
    ? z.unknown().optional().meta(unlisted)
    : internalLevel) as typeof internalLevel

// Publication under a contextual version, by a slug that may name an artefact or be free. Each call is one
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
            internalAccess: levelField(runtime),
            groups: groupReferences
              .max(maxGroupGrants)
              .optional()
              .describe('Groups to open the artefact to, by reference. External groups are Reader only.'),
          })
          .optional()
          .describe(
            runtime.config.contractVersion === '3'
              ? inheritedAudience
              : 'Separate from the context. For a new artefact, a field left out keeps its default. With a revision, only a Manager may name internalAccess, alone; raising it needs the power to open to that context internally. Change visibility and groups with set_audience.',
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

// The groups an agent can offer the person as recipients of one document.
export function contextualGroupsTool(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return tool(
    'list_groups',
    'Search, by text, the groups the application lets this person see in the context of one artefact they manage. It gives no right over the groups and changes nothing. addable says whether set_audience could add the group now; otherwise reason is power_missing (they cannot open that context to external groups), target_not_eligible or ceiling_route. Use the reference in set_audience, which decides again. Use nextCursor with the same slug and query for more.',
    z.strictObject({ slug, query: z.string().max(100).optional(), cursor }),
    (input) =>
      run('list_groups', input.slug, async (operation, id) => {
        const { groups, nextCursor } = await discoverRecipients(
          runtime.env.DB,
          operation,
          input.slug,
          id,
          input.query,
          input.cursor,
        )
        return { groups, nextCursor }
      }),
    true,
  )
}

// What delegated mode changes for the caller of a tool it shares with standalone.
export const contextualDescriptions: Record<string, string> = {
  get_artefact:
    'Inspect the head, owner, your access, tags, files and entry URL. Internal members also see whether the head has speaker notes. sharing gives the context, when you are attached to it, and independent facts about you there: receivesInternal, and openings to its internal audience, to identified external groups and to anonymous readers. They are no right on the artefact: only a Manager can use an opening. Managers also see internal access, whether groups have access (never which: see set_audience) and keyless share-link metadata. Keep the revision for conditional writes.',
  set_visibility:
    'Change canonical visibility without publishing a revision. Private uses the artefact audience; public lets everyone read. Making a private artefact public needs a context (else unbound_context) and sharing.openings.anonymous (else power_missing, or ceiling_route for a service): a refusal changes nothing. Keeping it public or making it private needs neither. This does not change the audience or share links. Report the resulting visibility.',
  create_share_link:
    'Create a bearer URL that anyone can use until revoked, even for a private artefact. Needs Manager access, a context (else unbound_context) and sharing.openings.anonymous (else power_missing, or ceiling_route for a service): a refusal creates no link; never make the artefact public instead. Share the URL only with its intended recipients. Only admins may supply their own key.',
  create_short_link:
    'Create a public short URL. An instance share URL can be used only by its artefact’s Managers, and needs sharing.openings.anonymous there. Anyone with the code follows it, so get explicit approval before creating one. Omit code to generate it.',
  update_short_link:
    'Point a short code at a new target, keeping its code and visit history. Another share URL requires Manager access to its artefact and sharing.openings.anonymous there. Get explicit approval first.',
}

const targetRefused = { reason: 'target_not_eligible', explanation: recipientExplanation }

// The whole audience as one write. No read names the groups under a contextual contract, so a change of
// groups that does not confirm the current ones is refused with what the Manager may see of them.
export function contextualAudienceTool(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return tool(
    'set_audience',
    'Change visibility, internal access and group grants as one write, without publishing a revision. Requires Manager access. In the context of the artefact, a higher internal access, a new external group and public visibility each need their own power (sharing.openings in get_artefact); a new internal group needs none, only that it is eligible there. Omitted values are unchanged; share links never change. Any change of groups must confirm the current ones: without a current presentation nothing is written, and the refusal audience_changed returns them with a presentation. Show them, get approval, then call again with it. Find groups to add with list_groups. power_missing, unbound_context, ceiling_route and target_not_eligible are refusals: do not retry them. target_not_eligible never says which group or why. unavailable is temporary. In every case nothing was written.',
    z.strictObject({
      slug,
      visibility: z.enum(['private', 'public']).optional(),
      internalAccess: levelField(runtime),
      groups: groupReferences
        .max(maxGroupGrants)
        .optional()
        .describe(
          'The complete list of visible groups to keep or add, by reference; a visible group left out loses its grant. Omit to keep every grant. Hidden grants are never listed and stay. External groups are Reader only.',
        ),
      removeHiddenGroups: z
        .literal(true)
        .optional()
        .describe('Remove every hidden grant counted. Only with explicit approval of that count.'),
      presentation: z
        .string()
        .max(64)
        .optional()
        .describe('audience.presentation from audience_changed, or from the last change of groups'),
    }),
    ({ slug, removeHiddenGroups: removeHidden, ...fields }) =>
      run('set_audience', slug, async ({ actor, groups: query }, id) => {
        if (!isDelegated(actor)) throw new Error('A contextual version requires delegated mode')
        const change = { ...fields, removeHidden }
        try {
          const audience = await setDelegatedAudience(runtime, actor, query, slug, change, id)
          const { visibility, internalAccess } = audience
          // Without groups in the change, the application described none.
          return fields.groups || removeHidden
            ? { visibility, ...publicAudience(audience) }
            : { visibility, internalAccess }
        } catch (error) {
          // The same answer for an unknown, hidden, archived or ineligible group.
          if (error instanceof GroupGrantWriteError)
            throw new ArtefactError(error.code, error.message, targetRefused)
          if (!(error instanceof StaleAudience) || !error.current) throw error
          const audience = publicAudience(error.current as DelegatedAudience)
          const extra = { reason: 'audience_changed', audience }
          throw new ArtefactError(error.code, error.message, extra)
        }
      }),
  )
}

// The audience as MCP returns it. `presentation` is what `set_audience` needs to change grants.
function publicAudience({ internalAccess, groups, hidden, presentation }: DelegatedAudience) {
  return { internalAccess, groups, hiddenGroups: hidden, presentation }
}
