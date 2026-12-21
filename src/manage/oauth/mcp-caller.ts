import { z } from 'zod'
import type { Env } from '../../config'
import { activeMember } from '../../core'
import { McpCredentialRevoked, mcpDatabase } from '../../core/mcp-authority'
import { grantMember } from '../../core/oauth-grants'
import type { McpCaller } from '../mcp'

export const grant = z.object({
  memberId: z.uuid(),
  provider: z.string(),
  subject: z.string(),
  sid: z.string().nullable(),
  grantedAt: z.number(),
  generation: z.number().int().nonnegative(),
  grantId: z.string().optional(),
})
const apiToken = z.object({
  memberId: z.uuid(),
  generation: z.int().nonnegative(),
  tokenId: z.string(),
  viaToken: z.literal(true),
})
// An application service authenticated by its access token (delegated mode only).
const service = z.strictObject({ service: z.string().min(1) })

async function oauthMember(
  bindings: Env,
  claims: z.infer<typeof grant>,
  grantId: string,
  delegated: boolean,
) {
  // OAuth Provider 1.4.0 refresh uses this same grant key. A token record alone is not enough.
  const key = `grant:${claims.memberId}:${grantId}`
  if ((await bindings.OAUTH_KV.get(key)) === null) return null
  return grantMember(bindings.DB, claims, grantId, delegated)
}

// The authenticated MCP caller and the database guarded by its credential. Standalone needs the
// active local member. Delegated checks credential validity only and leaves authority to each tool
// call's operation; a service has no local credential to guard.
export async function mcpCaller(
  bindings: Env,
  props: unknown,
  delegated: boolean,
): Promise<{ db: D1Database; operation: McpCaller } | null> {
  const external = apiToken.safeParse(props)
  if (external.success) {
    const { memberId, tokenId } = external.data
    const db = mcpDatabase(bindings.DB, external.data, delegated)
    const credential = { type: 'api-token', token: { tokenId, memberId } } as const
    if (delegated) return { db, operation: { credential } }
    const member = await activeMember(db, memberId).catch((error: unknown) => {
      if (error instanceof McpCredentialRevoked) return null
      throw error
    })
    return (
      member && { db, operation: { credential, member: { ...member, generation: external.data.generation } } }
    )
  }
  const oauth = grant.safeParse(props)
  const grantId = oauth.data?.grantId
  if (oauth.success && grantId) {
    const claims = { ...oauth.data, grantId }
    const member = await oauthMember(bindings, claims, grantId, delegated)
    const db = mcpDatabase(bindings.DB, claims, delegated)
    return (
      member && {
        db,
        operation: {
          credential: { type: 'oauth', grant: claims },
          member: { ...member, generation: claims.generation },
        },
      }
    )
  }
  const caller = delegated ? service.safeParse(props) : null
  return caller?.success
    ? { db: bindings.DB, operation: { credential: { type: 'service', subject: caller.data.service } } }
    : null
}
