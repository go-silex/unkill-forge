import type { Provider, Runtime } from '../../config'
import { recordRevocations } from '../../core/index'
import { readBoundedBody } from '../../http'
import { discover, InvalidProviderResponse, parseLogoutToken } from './providers'

function reply(status: number, body: string | null) {
  return new Response(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

export async function backchannel(req: Request, runtime: Runtime, provider: Provider): Promise<Response> {
  if (provider.type !== 'oidc' || provider.backchannelLogout === false) return reply(404, 'Not found')
  if (
    req.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
    'application/x-www-form-urlencoded'
  ) {
    return reply(400, 'Invalid logout request')
  }
  const body = await readBoundedBody(req, 16 * 1024)
  if (body === null) return reply(413, 'Logout request body exceeds 16 KiB')
  const tokens = new URLSearchParams(new TextDecoder().decode(body)).getAll('logout_token')
  const token = tokens[0]
  if (tokens.length !== 1 || !token) return reply(400, 'Invalid logout token')

  const as = await discover(provider)
  try {
    const verified = await parseLogoutToken(as, provider, token)
    // The verified issuer and client can be shared by multiple closed, named routes.
    const providers = [provider.id]
    const issuer = URL.parse(provider.issuer)?.href
    for (const peer of runtime.config.providers) {
      if (
        peer.id !== provider.id &&
        peer.type === 'oidc' &&
        peer.bootstrapAdmin &&
        peer.backchannelLogout &&
        peer.clientId === provider.clientId &&
        URL.parse(peer.issuer)?.href === issuer
      ) {
        providers.push(peer.id)
      }
    }
    if (await recordRevocations(runtime.env.DB, providers, { ...verified, now: Date.now() })) {
      return reply(200, null)
    }
    return reply(400, 'Invalid logout token')
  } catch (error) {
    if (error instanceof InvalidProviderResponse) return reply(400, 'Invalid logout token')
    throw error
  }
}
