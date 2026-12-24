import { env } from 'cloudflare:test'
import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { base64url } from 'jose'
import { expect } from 'vitest'
import type { Grant } from '../src/core/index'
import { type Browser, formValue, type Handle, jsonHeaders, location, manage, read } from './http'

// One OAuth client run through consent, code exchange, refresh and revocation on the real Worker.
export const resource = `${manage}/mcp`
export const redirectUri = 'https://client.example/callback'
export const registerBody = {
  client_name: 'Gate 0 Test Client',
  token_endpoint_auth_method: 'none',
  redirect_uris: [redirectUri],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
}
export const register = (send: Handle) =>
  send('/register', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(registerBody),
  })

export async function token(send: Handle, params: Record<string, string>, origin?: string) {
  return send('/token', {
    method: 'POST',
    headers: origin ? { Origin: origin } : undefined,
    body: new URLSearchParams(params),
  })
}

export async function tokens(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.json<{
    access_token: string
    refresh_token: string
    expires_in: number
    token_type: string
  }>()
  expect(body).toMatchObject({
    access_token: expect.any(String),
    refresh_token: expect.any(String),
    expires_in: 3600,
  })
  expect(body.access_token).toBeTruthy()
  expect(body.refresh_token).toBeTruthy()
  expect(body.token_type.toLowerCase()).toBe('bearer')
  return body
}

export async function authorize(
  send: Handle,
  b: Browser,
  verifyExplicitApproval: boolean,
  clientId?: string,
  callback = redirectUri,
) {
  if (!clientId) {
    const registered = await register(send)
    expect(registered.status).toBe(201)
    clientId = (await registered.json<{ client_id: string }>()).client_id
  }
  const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const state = 'gate-0-client-state'
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callback,
    response_type: 'code',
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    resource,
    scope: 'mcp',
  })
  async function consent() {
    const response = await b.request(`/authorize?${query}`)
    expect(response.status).toBe(200)
    const csp = response.headers
      .get('content-security-policy')
      ?.split(';')
      .map((directive) => directive.trim())
    expect(csp).toContain(`form-action 'self' ${new URL(callback).origin}`)
    expect(csp).toContain("frame-ancestors 'none'")
    const html = await response.text()
    if (clientId === `${manage}/oauth/clients/local.json`) {
      expect(html).toContain('Unverified client (local application)')
      expect(html).toContain('forge-badge--warn')
      expect(html).toContain('Local MCP client')
      expect(html).toContain('loopback address')
      expect(html).toContain(new URL(callback).host)
    } else if (!clientId?.startsWith('https://')) {
      expect(html).toContain('forge-badge--warn')
      expect(html).toContain('Unverified client')
    }
    return formValue(html, 'consent')
  }
  if (verifyExplicitApproval) {
    const form = await consent()
    expect((await b.post('/authorize', { consent: form, decision: 'approve' }, read)).status).toBe(403)
    expect((await b.post('/authorize', { consent: form })).status).toBe(400)
  }
  const approved = await b.post('/authorize', { consent: await consent(), decision: 'approve' })
  expect([302, 303]).toContain(approved.status)
  const redirect = location(approved)
  expect(redirect.origin + redirect.pathname).toBe(callback)
  expect(redirect.searchParams.get('state')).toBe(state)
  const code = redirect.searchParams.get('code')
  if (!code) throw new Error('Expected authorization code')
  const params = {
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    redirect_uri: callback,
    code_verifier: verifier,
    resource,
  }
  return {
    code,
    params,
    exchange: (origin?: string) => token(send, params, origin),
    refresh: (refreshToken: string) =>
      token(send, {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        resource,
      }),
    revoke: (refreshToken: string, origin?: string) =>
      token(send, { token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }, origin),
  }
}

// The props a real access token carries into the MCP handler, read back through the OAuth library.
const oauthApi = getOAuthApi(
  {
    apiRoute: '/mcp',
    apiHandler: { fetch: () => new Response(null) },
    defaultHandler: { fetch: () => new Response(null) },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    resourceMetadata: { resource: `${manage}/mcp`, authorization_servers: [manage] },
  },
  env,
)
export async function grantOf(accessToken: string) {
  const summary = await oauthApi.unwrapToken<Grant & { grantId: string }>(accessToken)
  if (!summary) throw new Error('Expected a live access token')
  return summary.grant.props
}

const digest = async (text: string) =>
  base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
// The reference the contract gives an agent, worked out from its credential alone and never from what
// Forge sends: one per API token or consent, without the token or grant ID in clear.
export const credentialReference = (instance: string, source: 'oauth' | 'api-token', id: string) =>
  digest(JSON.stringify(['forge-agent', instance, source, id]))
export async function agentReference(instance: string, bearer: string) {
  const { DB } = env as typeof env & { DB: D1Database }
  const token = await DB.prepare('SELECT id FROM api_tokens WHERE token_hash = ?')
    .bind(await digest(bearer))
    .first<string>('id')
  return token
    ? credentialReference(instance, 'api-token', token)
    : credentialReference(instance, 'oauth', (await grantOf(bearer)).grantId)
}
