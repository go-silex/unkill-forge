import { base64url, exportJWK, generateKeyPair, type JWK, type JWTPayload, SignJWT } from 'jose'
import { afterEach, beforeAll, expect, vi } from 'vitest'
import {
  Browser,
  clientId,
  issuer as defaultIssuer,
  type Handle,
  location,
  manage,
  navigation,
  oidcTestSecret,
  sessionCookie,
} from './http'

let signingKey: CryptoKey
let otherSigningKey: CryptoKey
let publicJwk: JWK
const kid = 'forge-test-key'
const epoch = () => Math.floor(Date.now() / 1000)

export function setupOidc() {
  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256')
    signingKey = privateKey
    otherSigningKey = (await generateKeyPair('RS256')).privateKey
    publicJwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
}

interface IdentityOptions {
  sid?: string
  token?: Record<string, unknown>
  userinfo?: Record<string, unknown>
  tokenIssuer?: string
  tokenAudience?: string
  wrongSignature?: boolean
}

export function mockProvider(
  authMethod: 'client_secret_basic' | 'client_secret_post' = 'client_secret_basic',
  upstreamError?: string,
  issuer = defaultIssuer,
) {
  const tokenReplies = new Map<
    string,
    { id_token: string; access_token: string; challenge: string; redirectUri: string }
  >()
  const profiles = new Map<string, JWTPayload>()
  const callbackPaths = new WeakMap<URL, string>()
  let serial = 0
  let exchanges = 0
  let requests = 0
  const fetchMock: typeof fetch = async (input, init) => {
    requests++
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== issuer) throw new Error(`Unexpected outbound request: ${url}`)
    if (request.method === 'GET') {
      switch (url.pathname) {
        case '/.well-known/openid-configuration':
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            userinfo_endpoint: `${issuer}/userinfo`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
            backchannel_logout_supported: true,
            backchannel_logout_session_supported: true,
          })
        case '/jwks':
          return Response.json({ keys: [publicJwk] })
        case '/userinfo': {
          const access = request.headers.get('authorization')?.replace(/^Bearer /i, '')
          const profile = access ? profiles.get(access) : undefined
          return profile ? Response.json(profile) : Response.json({ error: 'invalid_token' }, { status: 401 })
        }
      }
    }
    if (request.method === 'POST' && url.pathname === '/token') {
      exchanges++
      const params = await request.formData()
      const auth = request.headers.get('Authorization')
      const basic = auth?.startsWith('Basic ')
        ? atob(auth.slice(6))
            .split(':')
            .map((part) => new URLSearchParams(`value=${part}`).get('value'))
        : []
      const authenticated =
        authMethod === 'client_secret_basic'
          ? basic.length === 2 &&
            basic[0] === clientId &&
            basic[1] === oidcTestSecret &&
            !params.has('client_id') &&
            !params.has('client_secret')
          : auth === null &&
            params.get('client_id') === clientId &&
            params.get('client_secret') === oidcTestSecret
      if (!authenticated) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (upstreamError) return Response.json({ error: upstreamError }, { status: 400 })
      const code = params.get('code')
      if (code === 'unavailable') return Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
      const reply = typeof code === 'string' ? tokenReplies.get(code) : undefined
      if (!reply || typeof code !== 'string')
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      tokenReplies.delete(code)
      const verifier = new TextEncoder().encode(String(params.get('code_verifier') ?? ''))
      const challenge = base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', verifier)))
      if (challenge !== reply.challenge || params.get('redirect_uri') !== reply.redirectUri) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      return Response.json({
        id_token: reply.id_token,
        access_token: reply.access_token,
        token_type: 'Bearer',
        expires_in: 300,
      })
    }
    throw new Error(`Unexpected outbound request: ${request.method} ${url}`)
  }
  vi.stubGlobal('fetch', fetchMock)

  function jwt(claims: JWTPayload, options: IdentityOptions = {}) {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer(options.tokenIssuer ?? issuer)
      .setAudience(options.tokenAudience ?? clientId)
      .setIssuedAt(epoch())
      .setExpirationTime(epoch() + 300)
      .sign(options.wrongSignature ? otherSigningKey : signingKey)
  }

  function callback(authorize: URL, params: Record<string, string>) {
    const state = authorize.searchParams.get('state')
    if (!state) throw new Error('Missing OAuth state')
    const redirect = new URL(callbackPaths.get(authorize) ?? '/login/team/callback', manage)
    redirect.search = new URLSearchParams({ state, ...params }).toString()
    return redirect
  }

  async function issue(authorize: URL, subject: string, options: IdentityOptions = {}) {
    const nonce = authorize.searchParams.get('nonce')
    const challenge = authorize.searchParams.get('code_challenge')
    if (!nonce || !challenge) throw new Error('Missing nonce or PKCE challenge')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    const profile = {
      sub: subject,
      email: `${subject}@example.test`,
      name: subject,
      email_verified: true,
      active_member: true,
      hd: 'example.test',
    }
    const access = `upstream-access-${++serial}`
    const code = `upstream-code-${serial}`
    const idToken = await jwt(
      {
        ...profile,
        nonce,
        sid: options.sid ?? `${subject}-sid`,
        auth_time: epoch(),
        ...options.token,
      },
      options,
    )
    const redirectUri = new URL(callbackPaths.get(authorize) ?? '/login/team/callback', manage).href
    tokenReplies.set(code, { id_token: idToken, access_token: access, challenge, redirectUri })
    profiles.set(access, { ...profile, ...options.userinfo })
    return callback(authorize, { code })
  }

  async function begin(b: Browser, providerId = 'team') {
    const response = await b.request(`/login/${providerId}`, { headers: navigation })
    expect(response.status).toBe(302)
    const authorize = location(response)
    expect(authorize.origin).toBe(issuer)
    callbackPaths.set(authorize, `/login/${providerId}/callback`)
    return authorize
  }

  async function login(b: Browser, subject: string, options?: IdentityOptions, providerId = 'team') {
    return b.request(await issue(await begin(b, providerId), subject, options))
  }

  async function acceptInvite(
    b: Browser,
    link: string,
    subject: string,
    options?: IdentityOptions,
    providerId = 'team',
  ) {
    const entry = await b.request(link)
    expect(entry.status).toBe(303)
    const context = location(entry).searchParams.get('invite')
    if (!context) throw new Error('Missing invitation context')
    const start = await b.request(`/login/${providerId}?invite=${context}`)
    expect(start.status).toBe(302)
    const authorize = location(start)
    callbackPaths.set(authorize, `/login/${providerId}/callback`)
    return b.request(await issue(authorize, subject, options))
  }

  async function revalidate(b: Browser, subject: string, options?: IdentityOptions, providerId = 'team') {
    const response = await b.request('/artefacts', { headers: navigation })
    expect(response.status).toBe(302)
    const authorize = location(response)
    expect(authorize.origin).toBe(issuer)
    expect(authorize.searchParams.get('prompt')).toBe('none')
    callbackPaths.set(authorize, `/login/${providerId}/callback`)
    return b.request(await issue(authorize, subject, options))
  }

  async function signedIn(send: Handle, subject: string, options?: IdentityOptions, providerId = 'team') {
    const b = new Browser(send)
    const result = await login(b, subject, options, providerId)
    expect(result.status).toBe(302)
    expect(b.cookie(sessionCookie)).toBeTruthy()
    return b
  }
  function logoutToken(jti: string, claims: JWTPayload) {
    return jwt({
      jti,
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      ...claims,
    })
  }

  function sendLogout(send: Handle, token: string, providerId = 'team') {
    return send(`/login/${providerId}/backchannel-logout`, {
      method: 'POST',
      body: new URLSearchParams({ logout_token: token }),
    })
  }

  async function backchannel(send: Handle, jti: string, claims: JWTPayload) {
    return sendLogout(send, await logoutToken(jti, claims))
  }

  return {
    begin,
    callback,
    issue,
    login,
    signedIn,
    acceptInvite,
    revalidate,
    backchannel,
    logoutToken,
    sendLogout,
    get exchanges() {
      return exchanges
    },
    get requests() {
      return requests
    },
  }
}
