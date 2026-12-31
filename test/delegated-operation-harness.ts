import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, expect } from 'vitest'
import { type Config, configuration, type Env, type Runtime } from '../src/config'
import { hashSecret } from '../src/core/index'
import { lookupAuditAction } from '../src/core/operation-audit'
import { createOwnToken } from '../src/core/own-tokens'
import worker from '../src/index'
import { oauthFetch } from '../src/manage/oauth'
import { manageUi } from '../src/manage/ui'
import { manageUpload } from '../src/manage/upload'
import { allPowers, db, inheriting, localMember, seedFounder, unit } from './actor-projection-helpers'
import { clientId, configuredEnv, manage, navigation, provider } from './http'

// A delegated runtime whose application is reached only through the configured channel. Tests set
// `application.answer` and read `application.calls`; each test starts with confirmed internal facts.
export const instance = 'forge-example'
const source = {
  id: 'team',
  type: 'oidc',
  label: 'Test team',
  issuer: provider.issuer,
  clientId,
  revalidateAfterMinutes: 10,
}
export type Call = {
  path: string
  body: Record<string, unknown> & {
    operation_id: string
    actor: { kind: string; subject: string }
    describe?: string[]
    search?: { text: string; limit: number; cursor?: string }
  }
}
export type Answer = { status: number; body: unknown } | 'fail'
// The contract version of the suite: 3, but for the conformance that `contextual-conformance-*.test.ts` run
// again under version 2.
export let contract: '2' | '3' = '3'
// Everybody is attached to the one context of the documents. An internal person also holds every power there.
const attachment = (internal: boolean, powers: boolean) => {
  const held = inheriting(unit, powers ? allPowers : {})
  if (contract === '3') return held
  const { inherited_rank: _, ...shared } = held as Extract<typeof held, { inherited_rank: unknown }>
  return { ...shared, receive_internal: internal }
}
const facts = (kind: string, overrides: { affiliation?: string } = {}) => ({
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: [],
  contexts: [
    attachment(
      overrides.affiliation !== 'external',
      overrides.affiliation !== 'external' && kind !== 'service',
    ),
  ],
  ...overrides,
})

// The facts of an internal person who also holds `rank` in the context of the documents, with every power.
export const holding = (rank: 'reader' | 'editor' | 'manager') => ({
  contexts: [inheriting(unit, { ...allPowers, inherited_rank: rank })],
})

// The application, reached only through the configured channel. Every answer echoes its query.
export const confirm =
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
              eligible: true,
            },
      )
      return { status: 200, body: { ...body, groups } }
    }
    return { status: 200, body: { ...body, facts: facts(body.actor.kind, overrides) } }
  }
// A synthetic application directory: an entry with a label is discoverable, one without is hidden, and
// an unknown reference is hidden and inactive. A search page holds two groups, in directory order.
export type DirectoryEntry = { label?: string; active?: boolean; affiliation?: 'internal' | 'external' }
export const directory =
  (overrides: object, entries: Record<string, DirectoryEntry>) =>
  (call: Call): Answer => {
    const { path, body } = call
    if (!path.endsWith('/groups')) return confirm(overrides)(call)
    const descriptor = (ref: string) => {
      const { label, active = !!entries[ref], affiliation = 'internal' } = entries[ref] ?? {}
      return label
        ? { ref, discoverable: true, active, eligible: active, label, kind: 'team', affiliation }
        : { ref, discoverable: false, active }
    }
    if (!body.search) return { status: 200, body: { ...body, groups: (body.describe ?? []).map(descriptor) } }
    const { text, cursor = '0' } = body.search
    const start = Number(cursor)
    const found = Object.keys(entries).filter((ref) =>
      entries[ref].label?.toLowerCase().includes(text.toLowerCase()),
    )
    const next_cursor = start + 2 < found.length ? String(start + 2) : null
    return {
      status: 200,
      body: { ...body, groups: found.slice(start, start + 2).map(descriptor), next_cursor },
    }
  }
// `during` runs while a call is in flight, before the application answers it.
export const application: {
  calls: Call[]
  answer: (call: Call) => Answer
  during?: (call: Call) => Promise<unknown>
} = {
  calls: [],
  answer: confirm(),
}
const channel = {
  async fetch(input: RequestInfo | URL, init?: RequestInit) {
    const call = { path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) }
    application.calls.push(call)
    await application.during?.(call)
    const reply = application.answer(call)
    if (reply === 'fail') throw new Error('Unreachable application')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  },
}
const asked = (query: string) =>
  application.calls.filter(({ path }) => path === `/forge-authority/v${contract}/${query}`)
export const groupQueries = () => asked('groups')
export const lookups = () => asked('actor')

// `AUTHORITY` of an installation under contract version 3.
export const inheritedAuthority = (instance: string) =>
  JSON.stringify({
    mode: 'contextual-inherited',
    contractVersion: '3',
    instance,
    application: 'https://app.example',
    identitySource: 'team',
  })
export const shortOrigin = 'https://short.forge.example'
export let environment: Env = configuredEnv({
  ADMIN_EMAILS: '',
  ALLOW_DCR: 'true',
  SHORT_ORIGIN: shortOrigin,
  AUTH_PROVIDERS: JSON.stringify([source]),
  AUTHORITY: inheritedAuthority(instance),
  AUTHORITY_CHANNEL: channel,
})
const admitted = new WeakSet<Config>()
// An environment that the Worker admits, with the configuration it reads from it.
export function admit(env: Env): Runtime {
  const config = configuration(env)
  if (!config) throw new Error('Expected the Worker to admit this configuration')
  admitted.add(config)
  return { config, env }
}
export let runtime = admit(environment)

// `AUTHORITY` of an installation under contract version 2.
export const contextualAuthority = (instance: string) =>
  JSON.stringify({
    mode: 'contextual',
    contractVersion: '2',
    instance,
    application: 'https://app.example',
    identitySource: 'team',
  })
// Call before a suite is imported.
export function underVersion2() {
  contract = '2'
  environment = { ...environment, AUTHORITY: contextualAuthority(instance) }
  runtime = admit(environment)
}

// A request enters through the Worker, which admits the target's environment itself. Only a target that
// replaces the configuration, such as its locale, goes to the handler directly.
async function enter(
  request: Request,
  target: Runtime,
  handler: (ctx: ExecutionContext) => Response | Promise<Response>,
) {
  const ctx = createExecutionContext()
  const response = await (admitted.has(target.config) ? worker.fetch(request, target.env, ctx) : handler(ctx))
  await waitOnExecutionContext(ctx)
  return response
}

// Runs `change` right before the operation's write batch reaches the database: its first batch, or its
// first one once `ready`, for a caller whose own authentication already writes in a batch.
export function racing(change: () => Promise<unknown>, ready = () => true): Runtime {
  let raced = false
  const DB = new Proxy(db, {
    get(inner, property) {
      if (property !== 'batch') {
        const value = Reflect.get(inner, property)
        return typeof value === 'function' ? value.bind(inner) : value
      }
      return async (statements: D1PreparedStatement[]) => {
        if (!raced && ready()) {
          raced = true
          await change()
        }
        return inner.batch(statements)
      }
    },
  })
  return { ...runtime, env: { ...runtime.env, DB } }
}

export async function audits() {
  const { results } = await db
    .prepare('SELECT at, member_id, artefact_id, detail_json FROM audit_log WHERE action = ? ORDER BY rowid')
    .bind(lookupAuditAction)
    .all<{ at: number; member_id: null; artefact_id: null; detail_json: string }>()
  return results.map((row) => ({ ...row, detail: JSON.parse(row.detail_json) }))
}

// A browser session whose local row says pending and external: delegated rights ignore it.
export async function signedIn(id: string, subject: string) {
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

export function visit(session: { cookie: string }, path: string, init: RequestInit = {}, target = runtime) {
  const request = new Request(new URL(path, manage), {
    ...init,
    // A browser names the origin of every form it posts.
    headers: {
      ...navigation,
      ...session,
      ...(init.method === 'POST' && { origin: manage }),
      ...init.headers,
    },
  })
  return enter(request, target, () => manageUi.request(request, undefined, target))
}

export async function mcp(
  bearer: string,
  name: string,
  args: object = {},
  method = 'tools/call',
  target = runtime,
) {
  const request = new Request(`${manage}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-03-26',
      authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name, arguments: args } }),
  })
  return enter(request, target, (ctx) => oauthFetch(request, target, ctx))
}

export async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function putUpload(url: string, body: string, target = runtime) {
  const request = new Request(url, {
    method: 'PUT',
    body,
    headers: { 'content-length': String(body.length) },
  })
  return (await enter(request, target, () => manageUpload(request, new URL(url).pathname, target))).status
}

export async function toolResult(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { content: { text: string }[]; isError?: boolean } }>()
  return { isError: body.result.isError === true, value: JSON.parse(body.result.content[0].text) }
}

export async function token(subject: string | null) {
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

// Register after `setupStorage()`, whose hook creates the schema.
export function setupDelegatedOperations() {
  beforeEach(async () => {
    application.calls = []
    application.answer = confirm()
    application.during = undefined
    await seedFounder()
  })
}
