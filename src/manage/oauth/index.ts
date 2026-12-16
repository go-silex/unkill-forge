import { OAuthError, type OAuthHelpers, OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { z } from 'zod'
import type { Config, Env, Runtime } from '../../config'
import { activeMember, type Member } from '../../core'
import { useApiToken } from '../../core/admin'
import { McpCredentialRevoked, mcpDatabase } from '../../core/mcp-authority'
import {
  grantMember,
  recordAuthorizationCodeReplay,
  redeemAuthorizationCode,
  releaseAuthorizationCode,
} from '../../core/oauth-grants'
import { readBoundedBody } from '../../http'
import { messages } from '../../i18n'
import { handleMcp } from '../mcp'
import { omitClientAssertionMetadata, refuseClientAssertion, tokenCorsHeaders } from './client-auth'
import { authorize } from './consent'
import { recordRevokedGrants, UnrecordedRevocation } from './grant-revocations'
import { tokenRequestProblem } from './origins'

const grant = z.object({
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
type Redemption = { grantId?: string; retryableGrantWriteFailed: boolean }
type OAuthEnv = Env & Pick<Runtime, 'onRevisionCommitted'> & { redemption?: Redemption }
const providers = new WeakMap<Config, OAuthProvider<OAuthEnv>>()

export async function oauthFetch(
  request: Request,
  runtime: Runtime,
  ctx: ExecutionContext,
): Promise<Response> {
  const { config, env } = runtime
  let provider = providers.get(config)
  if (!provider) {
    const resource = `${config.manageOrigin}/mcp`
    provider = new OAuthProvider<OAuthEnv>({
      apiRoute: '/mcp',
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      ...(config.allowDcr ? { clientRegistrationEndpoint: '/register' } : {}),
      clientIdMetadataDocumentEnabled: true,
      // No last-good CIMD copy: past its HTTP cache lifetime, a failing document host refuses the client.
      clientIdMetadataDocumentFallback: false,
      accessTokenTTL: 3_600,
      refreshTokenTTL: 7 * 24 * 3_600,
      scopesSupported: ['mcp'],
      allowPrivateUseRedirectUris: true,
      allowTokenExchangeGrant: false,
      resourceMetadata: {
        resource,
        authorization_servers: [config.manageOrigin],
        resource_name: config.name,
      },
      async tokenExchangeCallback({ grantType, grantId, props, userId, env: bindings }) {
        const parsed = grant.safeParse(props)
        if (
          !parsed.success ||
          parsed.data.memberId !== userId ||
          (parsed.data.grantId && parsed.data.grantId !== grantId)
        ) {
          throw new OAuthError('invalid_grant', { description: 'Invalid authorization grant' })
        }
        let member: Member | null
        let redeemed = true
        try {
          member = await grantMember(bindings.DB, parsed.data, grantId)
          if (member && grantType === 'authorization_code') {
            redeemed = await redeemAuthorizationCode(bindings.DB, grantId, Date.now())
            if (redeemed && bindings.redemption) bindings.redemption.grantId = grantId
          }
        } catch {
          throw new OAuthError('temporarily_unavailable', {
            description: 'Authorization unavailable',
            statusCode: 503,
          })
        }
        if (!member) throw new OAuthError('invalid_grant', { description: 'Authorization revoked' })
        if (!redeemed)
          throw new OAuthError('invalid_grant', { description: 'Authorization code already used' })
        if (!parsed.data.grantId) return { newProps: { ...parsed.data, grantId } }
      },
      async resolveExternalToken({ token, env: bindings }) {
        const credential = await useApiToken(bindings.DB, token, Date.now())
        return credential ? { props: { ...credential, viaToken: true }, audience: resource } : null
      },
      apiHandler: {
        async fetch(req, bindings, auth) {
          const external = apiToken.safeParse(auth.props)
          const oauth = grant.safeParse(auth.props)
          const credential = external.success
            ? external.data
            : oauth.data?.grantId
              ? { ...oauth.data, grantId: oauth.data.grantId }
              : null
          const db = credential && mcpDatabase(bindings.DB, credential)
          const member =
            db && credential
              ? 'tokenId' in credential
                ? await activeMember(db, credential.memberId).catch((error: unknown) => {
                    if (error instanceof McpCredentialRevoked) return null
                    throw error
                  })
                : await oauthMember(bindings, credential, credential.grantId)
              : null
          if (!db || !member || !credential) {
            const metadata = `${config.manageOrigin}/.well-known/oauth-protected-resource/mcp`
            return new Response(null, {
              status: 401,
              headers: {
                'WWW-Authenticate': `Bearer realm="OAuth", resource_metadata="${metadata}", error="invalid_token"`,
              },
            })
          }
          if (req.method === 'GET')
            return new Response(null, { status: 405, headers: { Allow: 'POST, DELETE' } })
          return handleMcp(
            req,
            { config, env: { ...bindings, DB: db }, onRevisionCommitted: bindings.onRevisionCommitted },
            { ...member, generation: credential.generation },
            auth,
          )
        },
      },
      defaultHandler: {
        fetch(req, bindings) {
          if (new URL(req.url).pathname !== '/authorize')
            return new Response(messages(config).notFound, { status: 404 })
          return authorize(req, { config, env: bindings }, bindings.OAUTH_PROVIDER as OAuthHelpers)
        },
      },
    })
    providers.set(config, provider)
  }
  const bindings: OAuthEnv = {
    ...env,
    OAUTH_PROVIDER: undefined,
    onRevisionCommitted: runtime.onRevisionCommitted,
  }
  const { pathname } = new URL(request.url)
  if (request.method === 'POST' && pathname === '/token')
    return exchangeToken(provider, request, bindings, config, ctx)
  if (request.method === 'GET' && pathname === '/.well-known/oauth-authorization-server')
    return omitClientAssertionMetadata(await provider.fetch(request, bindings, ctx))
  return provider.fetch(request, bindings, ctx)
}

async function oauthMember(bindings: Env, claims: z.infer<typeof grant>, grantId: string) {
  // OAuth Provider 1.4.0 refresh uses this same grant key. A token record alone is not enough.
  const key = `grant:${claims.memberId}:${grantId}`
  if ((await bindings.OAUTH_KV.get(key)) === null) return null
  return grantMember(bindings.DB, claims, grantId)
}

const tokenBodyLimit = 16 * 1024

async function exchangeToken(
  provider: OAuthProvider<OAuthEnv>,
  request: Request,
  bindings: OAuthEnv,
  config: Config,
  ctx: ExecutionContext,
): Promise<Response> {
  const redemption: Redemption = { retryableGrantWriteFailed: false }
  const body = await readBoundedBody(request, tokenBodyLimit)
  if (body === null) {
    return Response.json(
      { error: 'invalid_request', error_description: 'Token request body exceeds 16 KiB' },
      { status: 413, headers: tokenCorsHeaders(request) },
    )
  }
  const form = await tokenForm(request, body)
  const refused = refuseClientAssertion(request, form)
  if (refused) return refused
  const problem = form && tokenRequestProblem(request, form, config)
  if (problem) {
    return Response.json(
      { error: 'invalid_request', error_description: problem },
      { status: 400, headers: tokenCorsHeaders(request) },
    )
  }
  const kv = recordRevokedGrants(bindings.OAUTH_KV, bindings.DB, form)
  bindings.redemption = redemption
  bindings.OAUTH_KV = new Proxy(kv, {
    get(target, key) {
      if (key === 'put') {
        const put: KVNamespace['put'] = async (name, value, options) => {
          try {
            await kv.put(name, value, options)
          } catch (error) {
            // A rate-limited grant write was rejected before the code was consumed.
            // If an access-token write fails or the result is uncertain, do not release.
            redemption.retryableGrantWriteFailed =
              name.startsWith('grant:') &&
              error instanceof Error &&
              /429 Too Many Requests/i.test(error.message)
            throw error
          }
        }
        return put
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  let response: Response
  try {
    response = await provider.fetch(
      new Request(request.url, { method: request.method, headers: request.headers, body }),
      bindings,
      ctx,
    )
  } catch (error) {
    if (error instanceof UnrecordedRevocation) return error.response(tokenCorsHeaders(request))
    if (!redemption.grantId) throw error
    return restartAuthorization(request)
  }
  if (response.status === 400 && form) await recordProviderReplay(form, response, bindings.DB)
  if (!redemption.grantId || (response.status < 500 && response.status !== 429)) return response
  if (response.status === 429 && redemption.retryableGrantWriteFailed) {
    try {
      if (await releaseAuthorizationCode(bindings.DB, redemption.grantId)) return response
    } catch {
      console.warn('OAuth code reservation could not be released')
    }
  }
  return restartAuthorization(request, response)
}

// Provider 1.4.0 parses /token with Request.formData(); URLSearchParams can disagree on edge input.
async function tokenForm(request: Request, body: Uint8Array<ArrayBuffer>): Promise<FormData | null> {
  const headers = new Headers()
  const type = request.headers.get('Content-Type')
  if (type) headers.set('Content-Type', type)
  try {
    return await new Request(request.url, { method: 'POST', headers, body }).formData()
  } catch {
    return null
  }
}

async function recordProviderReplay(form: FormData, response: Response, db: D1Database): Promise<void> {
  const error = await response.clone().json<{ error?: string; error_description?: string }>()
  // Provider 1.4.0 emits this description only after checking the code hash and client.
  if (error.error !== 'invalid_grant' || error.error_description !== 'Authorization code already used') return
  const code = form.get('code')
  if (form.get('grant_type') !== 'authorization_code' || typeof code !== 'string') return
  const parts = code.split(':')
  if (parts.length !== 3 || !parts[1]) return
  for (const delay of [50, 150, 0]) {
    try {
      await recordAuthorizationCodeReplay(db, parts[1])
      return
    } catch (error) {
      if (!delay) {
        // The provider has already deleted the grant from KV; see docs/spec.md §13.
        console.warn('OAuth code replay marker could not be written', error)
        return
      }
      await scheduler.wait(delay)
    }
  }
}

function restartAuthorization(request: Request, replaced?: Response): Response {
  const headers = replaced ? new Headers() : tokenCorsHeaders(request)
  if (replaced) {
    for (const [name, value] of replaced.headers) {
      if (name.startsWith('access-control-') || name === 'vary') headers.set(name, value)
    }
  }
  return Response.json(
    { error: 'invalid_grant', error_description: 'Token issuance failed; start a new authorization' },
    { status: 400, headers },
  )
}
