import { clientId, provider as oidcProvider, oidcTestSecret, runtime } from './http'

export const alphaToken = 'a'.repeat(32)
export const previousToken = 'p'.repeat(32)
export const betaToken = 'b'.repeat(32)
export const disabledToken = 'd'.repeat(32)
export const shortOrigin = 'https://short.forge.example'

export function directory() {
  const provider = (id: string, directorySync: boolean) => ({
    ...oidcProvider,
    id,
    label: id,
    clientId,
    directorySync,
  })
  const send = runtime({
    SHORT_ORIGIN: shortOrigin,
    AUTH_PROVIDERS: JSON.stringify([
      provider('alpha', true),
      provider('beta', true),
      provider('disabled', false),
    ]),
    AUTH_ALPHA_CLIENT_SECRET: oidcTestSecret,
    AUTH_BETA_CLIENT_SECRET: oidcTestSecret,
    AUTH_DISABLED_CLIENT_SECRET: oidcTestSecret,
    DIRECTORY_ALPHA_TOKEN: alphaToken,
    DIRECTORY_ALPHA_TOKEN_PREVIOUS: previousToken,
    DIRECTORY_BETA_TOKEN: betaToken,
    DIRECTORY_DISABLED_TOKEN: disabledToken,
  })
  const request = (path: string, init: RequestInit = {}, source = 'alpha') => {
    const headers = new Headers(init.headers)
    if (!headers.has('Authorization'))
      headers.set('Authorization', `Bearer ${source === 'beta' ? betaToken : alphaToken}`)
    return send(`/api/directory/${source}${path}`, { ...init, headers })
  }
  const put = (path: string, body: unknown, source = 'alpha') =>
    request(
      path,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      source,
    )
  const member = (subject: string, overrides: Record<string, unknown> = {}, source = 'alpha') =>
    put(
      `/members/${encodeURIComponent(subject)}`,
      { name: subject, affiliation: 'internal', status: 'active', ...overrides },
      source,
    )
  const group = (type: string, id: string, overrides: Record<string, unknown> = {}, source = 'alpha') =>
    put(
      `/groups/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
      { name: 'Research', kind: 'unit', affiliation: 'internal', status: 'active', ...overrides },
      source,
    )
  return { send, request, put, member, group }
}
