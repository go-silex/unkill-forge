import { AuthorizationError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { Config } from '../../config'
import { localClientPath } from './local-client'

export function isLocalClient(clientId: string, config: Config): boolean {
  return clientId === config.manageOrigin + localClientPath
}

function isForgeOrigin(value: unknown, config: Config): boolean {
  if (typeof value !== 'string') return false
  const origin = URL.parse(value)?.origin
  return (
    origin !== undefined &&
    (origin === config.readOrigin || origin === config.manageOrigin || origin === config.shortOrigin)
  )
}

function disallowedClientId(clientId: unknown, config: Config): boolean {
  return typeof clientId === 'string' && !isLocalClient(clientId, config) && isForgeOrigin(clientId, config)
}

export function parseAuthorizationRequest(request: Request, helpers: OAuthHelpers, config: Config) {
  const params = new URL(request.url).searchParams
  const clientId = params.get('client_id')
  if (disallowedClientId(clientId, config) || isForgeOrigin(params.get('redirect_uri'), config)) {
    // Do not redirect on errors before the provider validates the destination.
    throw new AuthorizationError('invalid_request', { description: 'Invalid authorization request' })
  }
  return helpers.parseAuthRequest(request)
}

export function tokenRequestProblem(request: Request, form: FormData, config: Config): string | undefined {
  if (form.getAll('code').length > 1) return 'Token request has more than one code'
  if (disallowedClientId(tokenClientId(request, form), config)) return 'Client ID origin is not allowed'
  if (isForgeOrigin(form.get('redirect_uri'), config)) return 'Redirect URI origin is not allowed'
}

function tokenClientId(request: Request, form: FormData): string | undefined {
  // The provider ignores empty form IDs and decodes Basic credentials per RFC 6749.
  const clientId = form
    .getAll('client_id')
    .find((value): value is string => typeof value === 'string' && value !== '')
  if (clientId) return clientId
  const basic = request.headers
    .get('Authorization')
    ?.match(/^basic[ \t](.*)$/i)?.[1]
    .trim()
  if (!basic || /[ \t]/.test(basic)) return undefined
  try {
    const credentials = atob(basic)
    const separator = credentials.indexOf(':')
    if (separator !== -1) return decodeURIComponent(credentials.slice(0, separator).replace(/\+/g, ' '))
  } catch {
    return undefined // Let the provider report malformed Basic credentials.
  }
}
