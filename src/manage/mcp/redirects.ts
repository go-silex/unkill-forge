import { z } from 'zod'
import type { Runtime } from '../../config'
import { arrivalRedirects, redirectBatchLimit, setRedirects } from '../../core/artefacts'
import { runOperation } from '../../core/operation'
import { maxRedirectPrefix } from '../../core/read-path'
import type { McpCaller } from './index'
import { tool } from './tool'

const prefix = z.string().max(maxRedirectPrefix)

// Each call is one operation (#356) on the redirects and target documents its prefixes named on arrival.
export function redirectsTool(runtime: Runtime, caller: McpCaller) {
  return tool(
    'set_redirects',
    'Add or remove path-prefix redirects as an administrator. Targets must be live artefacts in the same namespace. Use URL-encoded canonical paths. Share prefixes only move slugs, never keys.',
    z.strictObject({
      add: z.array(z.strictObject({ fromPrefix: prefix, toPrefix: prefix })).max(redirectBatchLimit),
      remove: z.array(prefix).max(redirectBatchLimit),
    }),
    async (input) => {
      const expected = await arrivalRedirects(runtime.env.DB, input)
      return runOperation(runtime, 'mcp.set_redirects', caller, ({ actor }) =>
        setRedirects(runtime, actor, input, expected),
      )
    },
  )
}
