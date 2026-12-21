import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { publicAudience } from '../../core/artefact-view'
import { setDelegatedAudience } from '../../core/delegated-audience'
import { discoverGroups } from '../../core/group-query'
import { runOperation } from '../../core/operation'
import type { McpCaller } from './index'
import { cursor, delegatedAudienceFields, slug } from './schemas'
import { documentOperation } from './settings'
import { tool } from './tool'

// Audience and group discovery over the application's groups (#354). A change is one operation with
// one description of the stored and requested groups; a search page is an operation of its own.
export function delegatedAudienceTools(runtime: Runtime, caller: McpCaller) {
  const run = documentOperation(runtime, caller)
  return [
    tool(
      'set_audience',
      'Change visibility, internal access and group grants as one write, without publishing a revision. Requires Manager access. Omitted values are unchanged; share links never change. To change grants, call get_artefact first and pass its audience.presentation. On conflict nothing was written: read the audience again and ask before retrying. Returns the resulting audience and its new presentation.',
      z.strictObject({ slug, ...delegatedAudienceFields }),
      ({ slug, visibility, internalAccess, groups, removeHiddenGroups: removeHidden, presentation }) => {
        if ((groups || removeHidden) && presentation === undefined)
          throw new ArtefactError(
            'invalid_input',
            'Pass the audience.presentation from get_artefact to change group grants',
          )
        return run('set_audience', slug, async ({ actor, groups: query }, id) => {
          if (!isDelegated(actor)) throw new Error('Application groups require delegated mode')
          const change = { visibility, internalAccess, groups, removeHidden, presentation }
          const audience = await setDelegatedAudience(runtime, actor, query, slug, change, id)
          return { visibility: audience.visibility, ...publicAudience(audience) }
        })
      },
    ),
    tool(
      'list_groups',
      'Search the application groups you may discover, active or not, by text. Internal members only. Use the reference in set_audience; finding a group grants nothing. Use nextCursor with the same query for more.',
      z.strictObject({ query: z.string().max(100).optional(), cursor }),
      ({ query, cursor }) =>
        runOperation(runtime, 'mcp.list_groups', caller, (context) => discoverGroups(context, query, cursor)),
      true,
    ),
  ]
}
