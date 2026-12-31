import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { GroupGrantWriteError, maxGroupGrants } from '../../core/artefact-grants'
import { arrivalId } from '../../core/artefact-head'
import { setDelegatedAudience } from '../../core/delegated-audience'
import { StaleAudience } from '../../core/delegated-audience-plan'
import type { DelegatedAudience } from '../../core/delegated-audience-view'
import { prepareInContext, publishInContext } from '../../core/delegated-publication'
import { discoverRecipients } from '../../core/group-query'
import { type DelegatedOperation, runDelegatedOperation } from '../../core/operation'
import { recipientExplanation } from '../../i18n-sharing'
import { MAX_ARTEFACT_FILES } from '../../settings'
import type { McpCaller } from '.'
import { checkBatch, checkContent, revisionContent, uploadBatch } from './revisions'
import { cursor, groupReferences, internalLevel, path, slug, tags } from './schemas'
import { documentOperation } from './settings'
import { tool } from './tool'

// The core refuses a list, whatever it holds, with its own reason: a target is exactly one context.
const context = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe(
    'The one context reference the person chose, unchanged. Always pass their choice; a list is refused. Omit it only when they chose none: Forge then keeps the context of the uploads, or takes the only unit they may create in. A revision keeps its own. A refusal lists the choices in contexts.',
  )

// Publication in delegated mode, by a slug that may name an artefact or be free. Each call is one
// operation, on the artefact the slug named on arrival; the core alone decides between a revision and a
// new artefact, its context and its audience.
export function publicationTools(runtime: Runtime, caller: McpCaller, ctx: ExecutionContext) {
  const run = async <T>(
    operation: string,
    slug: string,
    decide: (context: DelegatedOperation, expectedId: string) => Promise<T>,
  ) => {
    const expectedId = await arrivalId(runtime.env.DB, slug)
    return runDelegatedOperation(runtime, `mcp.${operation}`, null, caller, (context) =>
      decide(context, expectedId),
    )
  }
  const { maxBlobWritesPerCall } = runtime.config
  return [
    tool(
      'publish',
      'Create an artefact in one context or, with mode, publish a revision of one you can edit, with inline content or stored upload IDs. A revision keeps the context, visibility and groups. A new artefact is private by default with no groups. Internal people have the rank they currently hold in its context, so creating one also needs the power to open to that context internally (else power_missing), unless the person asks for audience.inheritsAccess false. Report the URL, revision, context and audience returned.',
      z.strictObject({
        slug,
        context,
        ...revisionContent,
        tags: tags.optional(),
        audience: z
          .strictObject({
            visibility: z.enum(['private', 'public']).optional(),
            internalAccess: internalLevel,
            inheritsAccess: z
              .boolean()
              .optional()
              .describe(
                'false: the ranks of the context give nothing on this artefact; only its owner, global administrators and the access you add can open it. Omitted: true.',
              ),
            groups: groupReferences
              .max(maxGroupGrants)
              .optional()
              .describe('Groups to open the artefact to, by reference. External groups are Reader only.'),
          })
          .optional()
          .describe(
            'Separate from the context, and for a new artefact only: a field left out keeps its default. Change the visibility, inherited access and groups of an existing one with set_audience.',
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
      'Prepare binary or large files for publish, in the context returned: the one of a new artefact, or the one that an artefact you can edit already has. A new artefact also needs the power to open to that context internally (else power_missing, and nothing is prepared), unless inheritsAccess is false; then pass the same choice to publish in audience, which decides again. PUT each file to its single-use URL with exact Content-Length, except when alreadyStored is true, then use the uploadId and path in publish. Publication never moves them to another context. Never share upload URLs.',
      z.strictObject({
        ...uploadBatch(maxBlobWritesPerCall),
        context,
        inheritsAccess: z
          .boolean()
          .optional()
          .describe('For a new artefact only: the audience.inheritsAccess that publish will receive.'),
      }),
      (input) =>
        run('create_uploads', input.slug, (operation, id) => prepareInContext(runtime, operation, input, id)),
      false,
      checkBatch(maxBlobWritesPerCall),
    ),
  ]
}

// The groups an agent can offer the person as recipients of one document.
export function delegatedGroupsTool(runtime: Runtime, caller: McpCaller) {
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
export const delegatedDescriptions: Record<string, string> = {
  get_artefact:
    'Inspect the head, owner, your access, tags, files and entry URL. inheritsAccess says whether internal people get the rank they hold in the context on this artefact; when false, that rank gives nothing here, and its owner, global administrators, granted groups, public visibility and share links are unchanged. Internal members also see whether the head has speaker notes. sharing gives the context, when you are attached to it, and facts about you there: inheritedRank, the rank you currently hold there, and openings to identified external groups and to anonymous readers. openings.internal only matters for creating or restoring an artefact there, or turning inheritsAccess on. An opening is no right on the artefact: only a Manager can use one. Managers also see whether groups have access (never which: see set_audience) and keyless share-link metadata. Keep the revision for conditional writes.',
  set_visibility:
    'Change canonical visibility without publishing a revision. Public lets everyone read. Private only means not public: inheritsAccess does not change, and groups and share links stay. Making a private artefact public needs a context (else unbound_context) and sharing.openings.anonymous (else power_missing, or ceiling_route for a service): a refusal changes nothing. Keeping it public or making it private needs neither. Report the resulting visibility.',
  create_share_link:
    'Create a bearer URL that anyone can use until revoked, even for a private artefact. Needs Manager access, a context (else unbound_context) and sharing.openings.anonymous (else power_missing, or ceiling_route for a service): a refusal creates no link; never make the artefact public instead. Share the URL only with its intended recipients. Only admins may supply their own key.',
  create_short_link:
    'Create a public short URL. An instance share URL can be used only by its artefact’s Managers, and needs sharing.openings.anonymous there. Anyone with the code follows it, so get explicit approval before creating one. Omit code to generate it.',
  update_short_link:
    'Point a short code at a new target, keeping its code and visit history. Another share URL requires Manager access to its artefact and sharing.openings.anonymous there. Get explicit approval first.',
}

const targetRefused = { reason: 'target_not_eligible', explanation: recipientExplanation }

// The whole audience as one write. No read names the groups, so a change of
// groups that does not confirm the current ones is refused with what the Manager may see of them.
export function delegatedAudienceTool(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return tool(
    'set_audience',
    'Change visibility and group grants as one write, without publishing a revision. Requires Manager access. inheritsAccess false takes away the rank internal people hold in the context, possibly yours too; it needs no power, changes nothing else, and remaining lists what can still open the artefact: public, groups (an inactive one opens nothing) or share_links. Show that list to the person. inheritsAccess true gives those ranks back and needs sharing.openings.internal. In that context, a new external group and public visibility each need their own power (sharing.openings in get_artefact); a new internal group needs none, only that it is eligible there. Omitted values are unchanged; share links never change. Any change of groups must confirm the current ones: without a current presentation nothing is written, and the refusal audience_changed returns them with a presentation. Show them, get approval, then call again with it. Find groups to add with list_groups. inherited_access_fixed, power_missing, unbound_context, ceiling_route and target_not_eligible are refusals: do not retry them. target_not_eligible never says which group or why. unavailable is temporary. In every case nothing was written.',
    z.strictObject({
      slug,
      visibility: z.enum(['private', 'public']).optional(),
      internalAccess: internalLevel,
      inheritsAccess: z
        .boolean()
        .optional()
        .describe('Whether the ranks people hold in the context apply to this artefact. Omit to keep it.'),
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
        if (!isDelegated(actor)) throw new Error('This tool requires delegated mode')
        const change = { ...fields, removeHidden }
        try {
          const audience = await setDelegatedAudience(runtime, actor, query, slug, change, id)
          // Without groups in the change, the application described none.
          const { visibility, inheritsAccess, remaining } = audience
          return {
            visibility,
            ...(fields.groups || removeHidden ? publicAudience(audience) : { inheritsAccess }),
            ...(remaining && { remaining }),
          }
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
function publicAudience({ inheritsAccess, groups, hidden, presentation }: DelegatedAudience) {
  return { inheritsAccess, groups, hiddenGroups: hidden, presentation }
}
