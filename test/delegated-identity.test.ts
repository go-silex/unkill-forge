import { env } from 'cloudflare:test'
import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { createLocalJWKSet, errors, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import { validateConfiguration } from '../src/config'
import { useApiToken } from '../src/core/admin'
import {
  type AuthenticatedCredential,
  auditAttribution,
  type Binding,
  bindIdentity,
  verifyServiceToken,
} from '../src/core/delegated-identity'
import { type Grant, hashSecret } from '../src/core/index'
import { createOwnToken, revokeOwnToken } from '../src/core/own-tokens'
import { lookupActor } from '../src/core/provider-client'
import { configuredEnv, manage, mcpCall, provider, runtime, setupStorage } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const db = (env as typeof env & { DB: D1Database }).DB
function delegatedAuthority(instance = 'forge-example') {
  const result = validateConfiguration(
    configuredEnv({
      ADMIN_EMAILS: '',
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]),
      AUTHORITY: JSON.stringify({
        mode: 'delegated',
        instance,
        application: 'https://app.example',
        identitySource: provider.id,
      }),
      // Never called: binding makes no lookup.
      AUTHORITY_CHANNEL: { fetch: () => Promise.reject(new Error('No application in tests')) },
    }),
  )
  if (!('config' in result) || result.config.authority.mode !== 'delegated')
    throw new Error('Expected a valid delegated configuration')
  return result.config.authority
}
const authority = delegatedAuthority()
const bind = (credential: AuthenticatedCredential, using = authority) => bindIdentity(db, using, credential)
function bound(binding: Binding) {
  if (!('bound' in binding)) throw new Error(`Expected a binding, got ${binding.refused}`)
  return binding.bound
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
async function oauthBinding(accessToken: string) {
  const summary = await oauthApi.unwrapToken<Grant & { grantId: string }>(accessToken)
  if (!summary) throw new Error('Expected a live access token')
  return bound(await bind({ type: 'oauth', grant: summary.grant.props }))
}
async function memberId(subject: string) {
  const id = await db
    .prepare('SELECT member_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(provider.id, subject)
    .first<string>('member_id')
  if (!id) throw new Error('Expected a signed-in member')
  return id
}

describe('consented MCP connections', () => {
  it('binds one agent per grant, kept by refresh and independent of other grants', async () => {
    const send = runtime({ ALLOW_DCR: 'true' })
    const person = await mockProvider().signedIn(send, 'two-assistants')
    const first = await authorize(send, person, false)
    const second = await authorize(send, person, false)
    const firstTokens = await tokens(await first.exchange())
    const secondTokens = await tokens(await second.exchange())
    const one = await oauthBinding(firstTokens.access_token)
    const two = await oauthBinding(secondTokens.access_token)
    const human = { kind: 'human', subject: 'two-assistants' }
    expect(one).toMatchObject({ instance: 'forge-example', actor: { kind: 'agent', represents: human } })
    expect(two).toMatchObject({ actor: { kind: 'agent', represents: human } })
    expect(two.actor.subject).not.toBe(one.actor.subject)

    const refreshed = await tokens(await first.refresh(firstTokens.refresh_token))
    expect(await oauthBinding(refreshed.access_token)).toEqual(one)

    // A new consent by the same client is a new agent; the earlier grant stays valid.
    const again = await authorize(send, person, false, first.params.client_id)
    const againTokens = await tokens(await again.exchange())
    const three = await oauthBinding(againTokens.access_token)
    expect([one.actor.subject, two.actor.subject]).not.toContain(three.actor.subject)

    // A definitive refusal is about one operation; it does not revoke the credential.
    const sent: unknown[] = []
    const application = {
      application: 'https://app.example',
      channel: {
        async fetch(_: RequestInfo | URL, init?: RequestInit) {
          const query = JSON.parse(String(init?.body))
          sent.push(query)
          return Response.json({ ...query, error: { class: 'identity_mismatch' } }, { status: 403 })
        },
      },
    }
    expect(await lookupActor(application, two)).toEqual({ outcome: 'refused', reason: 'identity_mismatch' })
    expect(sent).toEqual([{ contract_version: '1', ...two, operation_id: expect.stringMatching(/^op-/) }])
    expect((await mcpCall(send, secondTokens.access_token)).status).not.toBe(401)

    expect((await second.revoke(secondTokens.refresh_token)).status).toBe(200)
    expect((await mcpCall(send, secondTokens.access_token)).status).toBe(401)
    expect((await mcpCall(send, refreshed.access_token)).status).not.toBe(401)
    expect((await mcpCall(send, againTokens.access_token)).status).not.toBe(401)
  })
})

describe('personal API tokens', () => {
  it('binds an agent for the holder and gives a replacement token a new agent', async () => {
    await mockProvider().signedIn(runtime(), 'token-holder')
    const holder = { id: await memberId('token-holder'), generation: 0 }
    holder.generation =
      (await db
        .prepare('SELECT generation FROM members WHERE id = ?')
        .bind(holder.id)
        .first<number>('generation')) ?? 0
    const now = Date.now()
    const oldToken = await createOwnToken(db, holder, 'Assistant', now)
    if (!oldToken) throw new Error('Expected a token')
    const oldCredential = await useApiToken(db, oldToken, now)
    if (!oldCredential) throw new Error('Expected a live token')
    const old = bound(await bind({ type: 'api-token', token: oldCredential }))
    expect(old.actor).toMatchObject({ kind: 'agent', represents: { kind: 'human', subject: 'token-holder' } })

    const newToken = await createOwnToken(db, holder, 'Assistant', now + 1)
    if (!newToken) throw new Error('Expected a token')
    expect(await revokeOwnToken(db, holder.id, oldCredential.tokenId, now + 1)).toBe(true)
    expect(await useApiToken(db, oldToken, now + 2)).toBeNull()
    const newCredential = await useApiToken(db, newToken, now + 2)
    if (!newCredential) throw new Error('Expected a live token')
    const replacement = bound(await bind({ type: 'api-token', token: newCredential }))
    expect(replacement.actor.subject).not.toBe(old.actor.subject)
    expect(replacement.actor).toMatchObject({
      represents: old.actor.kind === 'agent' && old.actor.represents,
    })
  })

  it('refuses a local robot token and a holder without an identity at the identity source', async () => {
    const robot = crypto.randomUUID()
    const stale = crypto.randomUUID()
    const robotToken = `fgt_${'r'.repeat(43)}`
    await db.batch([
      db
        .prepare(`INSERT INTO members (id, name, kind, role, status, created_at, generation)
          VALUES (?, 'Synthetic robot', 'bot', 'admin', 'active', 1, 1),
            (?, 'Synthetic person', 'human', 'admin', 'active', 1, 1)`)
        .bind(robot, stale),
      db
        .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
          VALUES ('legacy', 'person-1', ?, 1, 1)`)
        .bind(stale),
      db
        .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
          VALUES (?, ?, 'Synthetic robot token', ?, ?, 1)`)
        .bind(crypto.randomUUID(), robot, robotToken.slice(0, 12), await hashSecret(robotToken)),
    ])
    const robotCredential = await useApiToken(db, robotToken, Date.now())
    if (!robotCredential) throw new Error('Expected a live robot token')
    expect(await bind({ type: 'api-token', token: robotCredential })).toEqual({ refused: 'local_robot' })
    expect(await bind({ type: 'api-token', token: { tokenId: 't-2', memberId: stale } })).toEqual({
      refused: 'missing_identity',
    })
  })
})

describe('browser sessions', () => {
  const member = {
    id: 'member-1',
    kind: 'human',
    name: 'Synthetic person',
    email: 'person@example.test',
    role: 'member',
    affiliation: 'internal',
    status: 'active',
  } as const
  const session = (overrides: object = {}, memberOverrides: object = {}) =>
    ({
      type: 'session',
      session: {
        provider: provider.id,
        subject: 'user-1001',
        member: { ...member, ...memberOverrides },
        ...overrides,
      },
    }) as AuthenticatedCredential

  it('binds the direct human by subject and copies no local rights', async () => {
    const binding = await bind(session())
    expect(binding).toEqual({
      bound: { instance: 'forge-example', actor: { kind: 'human', subject: 'user-1001' } },
    })
    // Stale local role, affiliation, status and email change nothing about the identity.
    expect(
      await bind(
        session(
          {},
          { role: 'admin', affiliation: 'external', status: 'removed', email: 'other@example.test' },
        ),
      ),
    ).toEqual(binding)
  })

  it('refuses a session from another provider and a local robot', async () => {
    expect(await bind(session({ provider: 'legacy' }))).toEqual({ refused: 'foreign_identity' })
    expect(await bind(session({}, { kind: 'bot' }))).toEqual({ refused: 'local_robot' })
  })
})

describe('application services', () => {
  const issuer = provider.issuer
  const audience = `${manage}/mcp`
  async function keySet() {
    const pairs = await Promise.all(
      ['k1', 'k2'].map(async (kid) => ({ kid, ...(await generateKeyPair('ES256')) })),
    )
    const jwks = createLocalJWKSet({
      keys: await Promise.all(
        pairs.map(async ({ kid, publicKey }) => ({ ...(await exportJWK(publicKey)), kid })),
      ),
    })
    const sign = (kid: string, claims: JWTPayload = {}, header: object = {}) => {
      const pair = pairs.find((entry) => entry.kid === kid)
      if (!pair) throw new Error('Unknown key')
      const now = Math.floor(Date.now() / 1000)
      const payload = { iss: issuer, aud: audience, sub: 'service-42', iat: now, exp: now + 300, ...claims }
      return new SignJWT({ client_id: 'svc-client', ...payload })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid, ...header })
        .sign(pair.privateKey)
    }
    return { jwks, sign }
  }
  const expected = () => ({ issuer, audience, now: Date.now() })

  it('keeps the service subject across key rotation and never binds a represented person', async () => {
    const { jwks, sign } = await keySet()
    const before = await verifyServiceToken(await sign('k1'), jwks, expected())
    const after = await verifyServiceToken(await sign('k2', { act: { sub: 'user-1001' } }), jwks, expected())
    expect(before).toEqual({ type: 'service', subject: 'service-42' })
    expect(after).toEqual(before)
    if (!after) throw new Error('Expected a service credential')
    const binding = bound(await bind(after))
    expect(binding).toEqual({ instance: 'forge-example', actor: { kind: 'service', subject: 'service-42' } })
    expect(auditAttribution(binding)).toEqual({
      subject: { instance: 'forge-example', subject: 'service-42' },
      kind: 'service',
    })
  })

  it.each([
    ['another audience', { aud: 'https://other.example/mcp' }, {}],
    ['another issuer', { iss: 'https://other-idp.example' }, {}],
    ['an ID token', {}, { typ: 'JWT' }],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 60 }, {}],
    ['an empty subject', { sub: ' ' }, {}],
    ['a non-string subject', { sub: 42 as unknown as string }, {}],
  ])('refuses %s', async (_, claims, header) => {
    const { jwks, sign } = await keySet()
    expect(await verifyServiceToken(await sign('k1', claims, header), jwks, expected())).toBeNull()
  })

  it.each([
    ['times out', new errors.JWKSTimeout()],
    [
      'answers with an error status',
      new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'),
    ],
    ['is malformed', new errors.JWKSInvalid()],
  ])('reports a key set that %s as temporary', async (_, failure) => {
    const { sign } = await keySet()
    await expect(
      verifyServiceToken(await sign('k1'), () => Promise.reject(failure), expected()),
    ).rejects.toBe(failure)
  })
})

describe('identity keys', () => {
  it('separates kinds, instances and credential sources that share a reference', async () => {
    const other = delegatedAuthority('forge-other')
    const grant = (grantId: string) =>
      ({
        type: 'oauth',
        grant: {
          memberId: 'm',
          provider: provider.id,
          subject: 'shared-1',
          sid: null,
          grantedAt: 1,
          generation: 0,
          grantId,
        },
      }) as const
    const human = bound(
      await bind({
        type: 'session',
        session: { provider: provider.id, subject: 'shared-1', member: { kind: 'human' } as never },
      }),
    )
    const service = bound(await bind({ type: 'service', subject: 'shared-1' }))
    expect(human.actor).not.toEqual(service.actor)
    const here = bound(await bind(grant('g-1')))
    const there = bound(await bind(grant('g-1'), other))
    expect(there.instance).toBe('forge-other')
    expect(there.actor.subject).not.toBe(here.actor.subject)
    // The agent reference never exposes the grant ID, and the audit names both identities.
    expect(JSON.stringify(auditAttribution(here))).not.toContain('g-1')
    expect(auditAttribution(here)).toEqual({
      subject: { instance: 'forge-example', subject: here.actor.subject, represents: 'shared-1' },
      kind: 'agent',
    })
    const holder = crypto.randomUUID()
    await db.batch([
      db
        .prepare(`INSERT INTO members (id, name, kind, role, status, created_at, generation)
          VALUES (?, 'Synthetic person', 'human', 'publisher', 'active', 1, 1)`)
        .bind(holder),
      db
        .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
          VALUES (?, 'shared-1', ?, 1, 1)`)
        .bind(provider.id, holder),
    ])
    const token = bound(await bind({ type: 'api-token', token: { tokenId: 'g-1', memberId: holder } }))
    expect(token.actor).toMatchObject({ kind: 'agent', represents: { subject: 'shared-1' } })
    expect(token.actor.subject).not.toBe(here.actor.subject)
  })
})
