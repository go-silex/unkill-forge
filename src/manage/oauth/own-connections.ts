import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import type { Runtime } from '../../config'
import { endedGrants, recordGrantRevocation } from '../../core/oauth-grants'
import { isLocalClient } from './origins'

// A person's own OAuth connections, one per consent. Like their API tokens, they are credentials, not
// rights: listing and ending them needs only the holder's session, never the application.
export type OwnConnection = {
  id: string
  // Null for the local client that this Forge describes itself. `domain`: named by the address of its
  // metadata, which consent fetched; any other name is the client's own claim.
  client: { name: string; domain: boolean } | null
  // Where consent sent the client's authorization code.
  destination: string | null
  createdAt: number
  // Absent until the client exchanges its code.
  endsAt: number | null
}

const pageSize = 50
const unused = { fetch: () => new Response(null, { status: 404 }) }
// The helpers read and delete the provider's KV records; they serve no route.
const oauthApi = ({ config, env }: Runtime) =>
  getOAuthApi(
    {
      apiRoute: '/mcp',
      apiHandler: unused,
      defaultHandler: unused,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      resourceMetadata: { resource: `${config.manageOrigin}/mcp` },
    },
    env,
  )

const host = (address: string | undefined) => {
  const url = address ? URL.parse(address) : null
  return url && (url.host || url.protocol)
}

export async function listOwnConnections(runtime: Runtime, holder: string, cursor?: string) {
  const { config, env } = runtime
  const api = oauthApi(runtime)
  const { items, cursor: nextCursor } = await api.listUserGrants(holder, { limit: pageSize, cursor })
  // KV can still return a grant for a while after its end; the database already refuses it.
  const ended = await endedGrants(
    env.DB,
    items.map(({ id }) => id),
  )
  const live = items.filter(({ id }) => !ended.has(id)).sort((a, b) => b.createdAt - a.createdAt)
  const connections = await Promise.all(
    live.map(async ({ id, clientId, redirectUri, createdAt, expiresAt }): Promise<OwnConnection> => {
      // A metadata address names its client without fetching it again.
      const domain = clientId.startsWith('https://') ? host(clientId) : null
      const name = domain ?? (await api.lookupClient(clientId))?.clientName ?? clientId
      return {
        id,
        client: isLocalClient(clientId, config) ? null : { name, domain: domain !== null },
        destination: host(redirectUri),
        createdAt: createdAt * 1000,
        endsAt: expiresAt === undefined ? null : expiresAt * 1000,
      }
    }),
  )
  return { connections, nextCursor }
}

// Ends one connection of its holder: false when they have no such connection. The database record alone
// refuses its next use, so it comes first; a provider record left behind grants nothing.
export async function endOwnConnection(runtime: Runtime, holder: string, id: string, now: number) {
  const { env } = runtime
  if ((await env.OAUTH_KV.get(`grant:${holder}:${id}`)) === null) return false
  await recordGrantRevocation(env.DB, id, now)
  try {
    await oauthApi(runtime).revokeGrant(id, holder)
  } catch {
    console.warn('OAuth grant records could not be removed')
  }
  return true
}
