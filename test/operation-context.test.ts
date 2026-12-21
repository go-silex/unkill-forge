import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Runtime, validateConfiguration } from '../src/config'
import { createOwnToken } from '../src/core/admin'
import { readBoundSession } from '../src/core/handoffs'
import { hashSecret } from '../src/core/index'
import { lookupAuditAction, runOperation } from '../src/core/operation'
import { publicHome } from '../src/core/read-path'
import { loginRoute } from '../src/manage/login'
import { oauthFetch } from '../src/manage/oauth'
import { adminPages } from '../src/manage/ui/admin-pages'
import { manageUi } from '../src/manage/ui/index'
import { artefact, db, grantReference, localMember, seedFounder } from './actor-projection-helpers'
import {
  Browser,
  clientId,
  configuredEnv,
  type Handle,
  manage,
  navigation,
  provider,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()

const instance = 'forge-example'
const source = {
  id: 'team',
  type: 'oidc',
  label: 'Test team',
  issuer: provider.issuer,
  clientId,
  revalidateAfterMinutes: 10,
}
type Call = {
  path: string
  body: Record<string, unknown> & { operation_id: string; actor: { subject: string }; describe?: string[] }
}
type Answer = { status: number; body: unknown } | 'fail'
const facts = (overrides: object = {}) => ({
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: [],
  external_sharing: false,
  ...overrides,
})

// The application, reached only through the configured channel. Every answer echoes its query.
let calls: Call[] = []
let answer: (call: Call) => Answer
const confirm =
  (overrides: object = {}, hidden: string[] = []) =>
  ({ path, body }: Call): Answer => {
    if (path.endsWith('/groups')) {
      const groups = (body.describe ?? []).map((ref) =>
        hidden.includes(ref)
          ? { ref, discoverable: false, active: true }
          : {
              ref,
              discoverable: true,
              active: true,
              label: `Label ${ref}`,
              kind: 'team',
              affiliation: 'internal',
            },
      )
      return { status: 200, body: { ...body, groups } }
    }
    return { status: 200, body: { ...body, facts: facts(overrides) } }
  }
const channel = {
  async fetch(input: RequestInfo | URL, init?: RequestInit) {
    const call = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
    calls.push(call)
    const reply = answer(call)
    if (reply === 'fail') throw new Error('Unreachable application')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  },
}
const lookups = () => calls.filter(({ path }) => path === '/forge-authority/v1/actor')

const environment = configuredEnv({
  ADMIN_EMAILS: '',
  AUTH_PROVIDERS: JSON.stringify([source]),
  AUTHORITY: JSON.stringify({
    mode: 'delegated',
    instance,
    application: 'https://app.example',
    identitySource: 'team',
  }),
  AUTHORITY_CHANNEL: channel,
})
const validated = validateConfiguration(environment)
if (!('config' in validated)) throw new Error(`Expected a delegated configuration: ${validated.errors}`)
const runtime: Runtime = { config: validated.config, env: { ...environment, DB: db } }

async function audits() {
  const { results } = await db
    .prepare('SELECT at, member_id, artefact_id, detail_json FROM audit_log WHERE action = ? ORDER BY rowid')
    .bind(lookupAuditAction)
    .all<{ at: number; member_id: null; artefact_id: null; detail_json: string }>()
  return results.map((row) => ({ ...row, detail: JSON.parse(row.detail_json) }))
}

// A browser session whose local row says pending and external: delegated rights ignore it.
async function signedIn(id: string, subject: string) {
  await localMember(id, { status: 'pending', affiliation: 'external' })
  const cookie = `cookie-${id}`
  const now = Date.now()
  await db.batch([
    db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
        VALUES ('team', ?, ?, 1, 0)`)
      .bind(subject, id),
    db
      .prepare(`INSERT INTO sessions (id_hash, member_id, provider, subject, auth_time, created_at,
          validated_at, expires_at, generation) VALUES (?, ?, 'team', ?, ?, ?, ?, ?, 1)`)
      .bind(await hashSecret(cookie), id, subject, now, now, now, now + 3_600_000),
  ])
  return { cookie: `__Host-forge-session=${cookie}` }
}

function visit(session: { cookie: string }, path: string, init: RequestInit = {}) {
  return adminPages.request(
    new Request(new URL(path, manage), { ...init, headers: { ...navigation, ...session, ...init.headers } }),
    undefined,
    runtime,
  )
}

async function mcp(bearer: string, name: string, args: object = {}, method = 'tools/call') {
  const ctx = createExecutionContext()
  const response = await oauthFetch(
    new Request(`${manage}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-03-26',
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name, arguments: args } }),
    }),
    runtime,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return response
}

async function toolResult(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { content: { text: string }[]; isError?: boolean } }>()
  return { isError: body.result.isError === true, value: JSON.parse(body.result.content[0].text) }
}

beforeEach(async () => {
  calls = []
  answer = confirm()
  await seedFounder()
})
afterEach(() => vi.unstubAllGlobals())

async function token(subject: string | null) {
  // Token props carry a UUID member ID.
  const id = crypto.randomUUID()
  await localMember(id)
  if (subject)
    await db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
        VALUES ('team', ?, ?, 1, 0)`)
      .bind(subject, id)
      .run()
  const bearer = await createOwnToken(db, { id, generation: 1 }, 'Assistant', Date.now())
  if (!bearer) throw new Error('Expected a token')
  return bearer
}

describe('a Manage catalogue page is one operation', () => {
  it('decides every row, count and facet with one lookup and records it without facts', async () => {
    const session = await signedIn('alice', 'user-1')
    for (let at = 1; at <= 3; at++) await artefact({ slug: `team-${at}`, internal: 'reader', at })
    await artefact({ slug: 'private-elsewhere', at: 4 })
    const granted = await artefact({ slug: 'granted', at: 5 })
    await grantReference(granted, 'grp-7', 'reader')
    answer = confirm({ groups: ['grp-7'] })

    const response = await visit(session, '/artefacts')
    const html = await response.text()
    expect(response.status).toBe(200)
    for (const slug of ['team-1', 'team-2', 'team-3', 'granted']) expect(html).toContain(slug)
    expect(html).not.toContain('private-elsewhere')
    // One fact lookup for the page, then one description because the page offers a group.
    expect(calls.map(({ path }) => path)).toEqual(['/forge-authority/v1/actor', '/forge-authority/v1/groups'])
    expect(calls[1].body.describe).toEqual(['grp-7'])
    expect(html).toContain('Label grp-7')

    const [entry] = await audits()
    expect(await audits()).toHaveLength(1)
    expect(entry).toMatchObject({ member_id: null, artefact_id: null })
    expect(entry.detail).toEqual({
      operation_id: lookups()[0].body.operation_id,
      subject: { instance, subject: 'user-1' },
      kind: 'human',
      operation: 'manage.catalogue',
      confirmation: 'confirmed',
      outcome: 'allowed',
      contract_version: '1',
    })
    expect(entry.detail_json).not.toMatch(/grp-|affiliation|internal|"facts"|"groups"|cookie/)
  })

  it('makes no group query when no group can be offered', async () => {
    const session = await signedIn('alice', 'user-1')
    await artefact({ slug: 'plain', internal: 'reader' })
    expect((await visit(session, '/artefacts')).status).toBe(200)
    expect(calls.map(({ path }) => path)).toEqual(['/forge-authority/v1/actor'])
  })

  it('refuses inactive facts and an unavailable application without a local fallback', async () => {
    const session = await signedIn('alice', 'user-1')
    await artefact({ slug: 'team', internal: 'reader' })
    answer = confirm({ status: 'inactive' })
    const denied = await visit(session, '/artefacts')
    expect(denied.status).toBe(403)
    expect(await denied.text()).not.toContain('team')

    answer = () => 'fail'
    const unavailable = await visit(session, '/artefacts')
    expect(unavailable.status).toBe(503)
    expect(unavailable.headers.get('Retry-After')).toBe('5')
    expect(await unavailable.text()).not.toContain('>team<')

    // External facts read nothing private even though the local row is unchanged.
    answer = confirm({ affiliation: 'external' })
    expect(await (await visit(session, '/artefacts')).text()).not.toContain('team')
    // Inactive facts confirm the identity and deny the operation.
    expect((await audits()).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual([
      ['confirmed', 'denied'],
      ['unavailable', 'unavailable'],
      ['confirmed', 'allowed'],
    ])
    expect(lookups()).toHaveLength(3)
  })

  it('continues under the same facts and restarts the listing under changed facts', async () => {
    const session = await signedIn('alice', 'user-1')
    await db.batch(
      Array.from({ length: 51 }, (_, index) =>
        db
          .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
            updated_at, owner_id, internal_access) VALUES (?1, ?2, ?2, 'private', 1, 'founder', ?3, ?3, 'founder', 'reader')`)
          .bind(crypto.randomUUID(), `page-${index}`, index + 1),
      ),
    )
    const first = await (await visit(session, '/artefacts')).text()
    const next = /href="(\/artefacts\?[^"]*cursor=[^"]+)"/.exec(first)?.[1]?.replaceAll('&amp;', '&')
    if (!next) throw new Error('Expected a next page')

    const same = await (await visit(session, next)).text()
    expect(same).toContain('page-0')
    expect(same).not.toContain('Your role or group memberships changed')

    answer = confirm({ groups: ['grp-new'] })
    const changed = await (await visit(session, next)).text()
    expect(changed).toContain('Your role or group memberships changed')
    expect(changed).not.toContain('page-0')
    expect(lookups()).toHaveLength(3)
  })

  it('filters by an opaque group reference across pages and selects nothing by a hidden group', async () => {
    const session = await signedIn('alice', 'user-1')
    const reference = 'division:42'
    for (let index = 0; index < 51; index++)
      await grantReference(await artefact({ slug: `div-${index}`, at: index + 1 }), reference, 'reader')
    await artefact({ slug: 'elsewhere', internal: 'reader', at: 100 })
    answer = confirm({ groups: [reference] })

    const filtered = `/artefacts?group=${encodeURIComponent(reference)}`
    const first = await visit(session, filtered)
    expect(first.status).toBe(200)
    const firstHtml = await first.text()
    expect(firstHtml).toContain('div-50')
    expect(firstHtml).toContain(`Label ${reference}`)
    expect(firstHtml).not.toContain('elsewhere')
    const next = /href="(\/artefacts\?[^"]*cursor=[^"]+)"/.exec(firstHtml)?.[1]?.replaceAll('&amp;', '&')
    if (!next) throw new Error('Expected a next page')
    const second = await (await visit(session, next)).text()
    expect(second).toContain('div-0')
    expect(second).not.toContain('Your role or group memberships changed')
    // One description per page answers both the offered choices and the selection.
    const described = calls.filter(({ path }) => path.endsWith('/groups'))
    expect(described.map(({ body }) => body.describe)).toEqual([[reference], [reference]])

    // A group the application hides selects nothing, so no document reveals its grant.
    answer = confirm({ groups: [reference] }, [reference])
    const hidden = await visit(session, filtered)
    expect(hidden.status).toBe(200)
    const hiddenHtml = await hidden.text()
    expect(hiddenHtml).not.toMatch(/div-\d/)
    expect(hiddenHtml).not.toContain(`Label ${reference}`)
    expect(lookups()).toHaveLength(3)
  })

  it('offers the same choices at saturation whether the selection is hidden, unknown or visible', async () => {
    const session = await signedIn('alice', 'user-1')
    // Two readable artefacts carry 100 references with equal counts: ref-099 ranks last, outside the
    // 99 offered candidates; ref-005 is ranked and hidden.
    const refs = Array.from({ length: 100 }, (_, index) => `ref-${String(index).padStart(3, '0')}`)
    for (const [index, slug] of ['low', 'high'].entries()) {
      const id = await artefact({ slug, internal: 'reader', at: index + 1 })
      for (const ref of refs.slice(index * 50, index * 50 + 50)) await grantReference(id, ref, 'reader')
    }
    answer = confirm({}, ['ref-005', 'unknown'])
    const choices = (html: string) => [...html.matchAll(/Label (ref-\d+)/g)].map(([, ref]) => ref)
    const page = async (group: string) => {
      calls = []
      const html = await (await visit(session, `/artefacts?group=${group}`)).text()
      const described = calls.filter(({ path }) => path.endsWith('/groups'))
      expect(described).toHaveLength(1)
      return { html, described: described[0].body.describe ?? [] }
    }

    const hidden = await page('ref-005')
    const unknown = await page('unknown')
    expect(choices(hidden.html)).toEqual(choices(unknown.html))
    expect(choices(hidden.html)).toHaveLength(98)
    expect(choices(hidden.html)).not.toContain('ref-099')
    for (const { html } of [hidden, unknown]) expect(html).not.toMatch(/>(low|high)</)
    // A ranked selection is not described twice.
    expect(hidden.described).toEqual(refs.slice(0, 99))
    expect(unknown.described).toEqual([...refs.slice(0, 99), 'unknown'])

    // A visible selection outside the ranking still filters, with the same single description.
    const visible = await page('ref-099')
    expect(visible.described).toEqual([...refs.slice(0, 99), 'ref-099'])
    expect(visible.html).toMatch(/>high</)
    expect(visible.html).not.toMatch(/>low</)
  })

  it('sends an anonymous read-origin visitor to the public gallery and a signed-in one to the catalogue', async () => {
    const gallery: Runtime = { ...runtime, config: { ...runtime.config, publicIndex: true } }
    const anonymous = await manageUi.request(
      new Request(`${manage}/?from=read`, { headers: navigation }),
      undefined,
      gallery,
    )
    expect(anonymous.status).toBe(302)
    expect(anonymous.headers.get('location')).toBe(`${runtime.config.readOrigin}${publicHome}`)
    const session = await signedIn('alice', 'user-1')
    const home = await manageUi.request(
      new Request(`${manage}/`, { headers: { ...navigation, ...session } }),
      undefined,
      runtime,
    )
    expect(home.status).toBe(303)
    expect(home.headers.get('location')).toBe('/artefacts')
    expect(calls).toEqual([])
  })

  it('serves no route that would decide with the local member', async () => {
    const session = await signedIn('alice', 'user-1')
    await artefact({ slug: 'team', internal: 'manager' })
    for (const path of ['/artefacts/team', '/tokens', '/admin/redirects'])
      expect((await visit(session, path)).status).toBe(404)
    const favourite = await visit(session, '/artefacts', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: 'slug=team&saved=1',
    })
    expect(favourite.status).toBe(404)
    // The read origin treats the visitor as anonymous: public and share-link delivery are unchanged.
    expect(await readBoundSession(runtime, 'anything', Date.now())).toBeNull()
    expect(calls).toEqual([])
    expect(await audits()).toEqual([])
  })
})

describe('an MCP tool call is one operation', () => {
  it('looks up each call afresh under one credential and sees a withdrawal at the next call', async () => {
    const bearer = await token('user-2')
    for (let at = 1; at <= 3; at++) await artefact({ slug: `doc-${at}`, internal: 'reader', at })

    const allowed = await toolResult(await mcp(bearer, 'list_artefacts'))
    expect(allowed.isError).toBe(false)
    expect(allowed.value.artefacts.map(({ slug }: { slug: string }) => slug)).toEqual([
      'doc-3',
      'doc-2',
      'doc-1',
    ])

    // The local row stays active and internal: only the application's answer withdraws access.
    answer = confirm({ status: 'inactive' })
    const withdrawn = await toolResult(await mcp(bearer, 'list_artefacts'))
    expect(withdrawn).toMatchObject({ isError: true, value: { error: 'forbidden' } })

    answer = () => 'fail'
    const unavailable = await toolResult(await mcp(bearer, 'list_artefacts'))
    expect(unavailable).toMatchObject({ isError: true, value: { error: 'unavailable', retryable: true } })

    const sent = lookups().map(({ body }) => body)
    expect(sent).toHaveLength(3)
    expect(new Set(sent.map(({ operation_id }) => operation_id)).size).toBe(3)
    const entries = await audits()
    expect(entries.map(({ detail }) => detail.outcome)).toEqual(['allowed', 'denied', 'unavailable'])
    for (const [index, { detail, detail_json }] of entries.entries()) {
      expect(detail).toMatchObject({
        operation_id: sent[index].operation_id,
        subject: { instance, represents: 'user-2' },
        kind: 'agent',
        operation: 'mcp.list_artefacts',
      })
      expect(detail.subject.subject).toBe(sent[index].actor.subject)
      expect(detail_json).not.toContain(bearer)
      expect(detail_json).not.toMatch(/tokenId|grp-|"facts"|"groups"/)
    }
  })

  it('offers only operation tools and refuses an unbound holder before any lookup', async () => {
    const bearer = await token('user-2')
    const listed = await mcp(bearer, '', {}, 'tools/list')
    const { result } = await listed.json<{ result: { tools: { name: string }[] } }>()
    expect(result.tools.map(({ name }) => name)).toEqual(['list_artefacts'])
    expect(await toolResult(await mcp(bearer, 'whoami'))).toMatchObject({ isError: true })
    expect(calls).toEqual([])

    const unbound = await token(null)
    expect(await toolResult(await mcp(unbound, 'list_artefacts'))).toMatchObject({
      isError: true,
      value: { error: 'forbidden' },
    })
    expect(calls).toEqual([])
    const [entry] = await audits()
    expect(entry.detail).toEqual({
      operation_id: expect.stringMatching(/^op-/),
      subject: { instance },
      operation: 'mcp.list_artefacts',
      confirmation: 'unbound',
      outcome: 'denied',
      contract_version: '1',
    })
  })

  it('binds an application service from its access token', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256' }
    const issuer = provider.issuer
    let reachable = true
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      if (!reachable) throw new Error('Unreachable identity source')
      const url = String(input)
      if (url === `${issuer}/.well-known/openid-configuration`)
        return Response.json({
          issuer,
          jwks_uri: `${issuer}/jwks`,
          authorization_endpoint: `${issuer}/authorize`,
        })
      if (url === `${issuer}/jwks`) return Response.json({ keys: [jwk] })
      return new Response(null, { status: 404 })
    })
    const now = Math.floor(Date.now() / 1000)
    const bearer = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(`${manage}/mcp`)
      .setSubject('service-42')
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey)
    await artefact({ slug: 'shared', internal: 'reader' })

    const listed = await toolResult(await mcp(bearer, 'list_artefacts'))
    expect(listed.value.artefacts.map(({ slug }: { slug: string }) => slug)).toEqual(['shared'])
    expect(lookups()[0].body.actor).toEqual({ kind: 'service', subject: 'service-42' })
    expect((await audits())[0].detail).toMatchObject({
      subject: { instance, subject: 'service-42' },
      kind: 'service',
    })

    // A service token that cannot be checked now is a temporary refusal, not a local decision.
    reachable = false
    const refused = await mcp(bearer, 'list_artefacts')
    expect(refused.status).toBe(503)
    expect(lookups()).toHaveLength(1)
  })
})

describe('an MCP catalogue continuation', () => {
  it('pages an opaque group reference, restarts under changed facts and hides a hidden group', async () => {
    const bearer = await token('user-3')
    const reference = 'division:42'
    for (let index = 0; index < 51; index++)
      await grantReference(await artefact({ slug: `div-${index}`, at: index + 1 }), reference, 'reader')
    answer = confirm({ groups: [reference] })
    const list = (args: object) => mcp(bearer, 'list_artefacts', { group: reference, ...args })

    const first = await toolResult(await list({}))
    expect(first.value.artefacts).toHaveLength(50)
    const second = await toolResult(await list({ cursor: first.value.nextCursor }))
    expect(second.value.artefacts.map(({ slug }: { slug: string }) => slug)).toEqual(['div-0'])

    answer = confirm({ groups: [reference, 'grp-new'] })
    const changed = await toolResult(await list({ cursor: first.value.nextCursor }))
    expect(changed.isError).toBe(true)
    expect(changed.value.message).toMatch(/restart/)

    answer = confirm({ groups: [reference] }, [reference])
    const hidden = await toolResult(await list({}))
    expect(hidden.value).toEqual({ artefacts: [] })
    expect(calls.filter(({ path }) => path.endsWith('/groups')).map(({ body }) => body.describe)).toEqual([
      [reference],
      [reference],
      [reference],
      [reference],
    ])
    // Confirmation stays distinct from the outcome of a call that fails after it.
    expect((await audits()).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual([
      ['confirmed', 'allowed'],
      ['confirmed', 'allowed'],
      ['confirmed', 'failed'],
      ['confirmed', 'allowed'],
    ])
  })
})

describe('browser sign-in in delegated mode', () => {
  setupOidc()

  it('signs in and revalidates a verified person without local admission', async () => {
    const idp = mockProvider()
    const send: Handle = async (path, init) => {
      const request = new Request(new URL(path, manage), init)
      return new URL(request.url).pathname.startsWith('/login/')
        ? loginRoute(request, runtime)
        : manageUi.fetch(request, runtime)
    }
    const b = new Browser(send)
    expect((await idp.login(b, 'user-9')).status).toBe(302)
    await artefact({ slug: 'team', internal: 'reader' })
    const listed = await b.request('/artefacts', { headers: navigation })
    expect(listed.status).toBe(200)
    expect(await listed.text()).toContain('team')
    expect(lookups()[0].body.actor).toEqual({ kind: 'human', subject: 'user-9' })

    // Revalidation after the freshness interval keeps the session: no local status decides.
    await db.prepare('UPDATE sessions SET validated_at = 0').run()
    expect((await idp.revalidate(b, 'user-9')).status).toBe(302)
    expect((await b.request('/artefacts', { headers: navigation })).status).toBe(200)
    expect(lookups()).toHaveLength(2)
  })
})

describe('standalone operations', () => {
  it('run as the local member with no lookup and no lookup audit', async () => {
    const standalone = configuredEnv()
    const result = validateConfiguration(standalone)
    if (!('config' in result)) throw new Error('Expected a standalone configuration')
    const member = await localMember('dana')
    const seen = await runOperation(
      { config: result.config, env: { ...standalone, DB: db } },
      'manage.catalogue',
      { credential: { type: 'api-token', token: { tokenId: 't', memberId: member.id } }, member },
      async ({ actor, groups }) => ({ actor, groups }),
    )
    expect(seen).toEqual({ actor: member, groups: null })
    expect(calls).toEqual([])
    expect(await audits()).toEqual([])
  })
})
