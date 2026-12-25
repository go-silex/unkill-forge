import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'
import { expect, vi } from 'vitest'
import type { Runtime } from '../src/config'
import type { ArtefactAccess, InternalAccess } from '../src/core/artefact-access'
import { publish } from '../src/core/artefacts'
import { lookupAuditAction } from '../src/core/operation-audit'
import { db, delegated, grantReference } from './actor-projection-helpers'
import { contextualDocument } from './contextual-documents'
import {
  type Answer,
  application,
  audits,
  type Call,
  contract,
  type DirectoryEntry,
  directory,
  environment,
  instance,
  lookups,
  mcp,
  runtime,
  toolResult,
  unit,
  visit,
} from './delegated-operation-harness'
import { type Browser, manage, provider, runtime as worker } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider } from './oidc'

// The conformance fixture of ADR-0002 §10: a synthetic application that owns people, services and a
// group hierarchy, and one person's real clients. Everything in it is invented and in memory; what it
// shows about Forge is no proof about a real provider.

export type Person = {
  status: 'active' | 'inactive'
  affiliation: 'internal' | 'external'
  administration: { global: boolean; scopes: string[] }
  // Direct memberships. An answer adds every group above them.
  memberships: Set<string>
}
type Directory = {
  people: Map<string, Person>
  services: Map<string, Person>
  groups: Map<string, { label: string; parent?: string }>
}

export const person = (memberships: string[] = [], overrides: Partial<Person> = {}): Person => ({
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  memberships: new Set(memberships),
  ...overrides,
})

export class SyntheticApplication {
  #committed: Directory

  constructor(people: Record<string, Person>, services: Record<string, Person> = {}) {
    this.#committed = {
      people: new Map(Object.entries(people)),
      services: new Map(Object.entries(services)),
      groups: new Map([
        ['grp-organization', { label: 'Label organization' }],
        ['grp-division', { label: 'Label division', parent: 'grp-organization' }],
        ['grp-team', { label: 'Label team', parent: 'grp-division' }],
        ['grp-guild', { label: 'Label guild' }],
      ]),
    }
    application.answer = this.answer
  }

  // One source transaction. Its draft is invisible to every answer until `commit`.
  begin() {
    const draft = structuredClone(this.#committed)
    return {
      ...draft,
      commit: () => {
        this.#committed = draft
      },
      rollback: () => {},
    }
  }

  change(edit: (draft: Directory) => void) {
    const transaction = this.begin()
    edit(transaction)
    transaction.commit()
  }

  member(subject: string, edit: (person: Person) => void) {
    this.change(({ people }) => {
      const found = people.get(subject)
      if (!found) throw new Error(`Unknown person ${subject}`)
      edit(found)
    })
  }

  // Answers one query from committed state only, whatever the operation is.
  answer = (call: Call): Answer => {
    const { people, services, groups } = this.#committed
    const { kind, subject, represents } = call.body.actor as {
      kind: string
      subject: string
      represents?: { subject: string }
    }
    const found =
      kind === 'service'
        ? services.get(subject)
        : people.get(kind === 'agent' ? `${represents?.subject}` : subject)
    if (!found) return { status: 403, body: { ...call.body, error: { class: 'identity_mismatch' } } }
    const { memberships, ...facts } = found
    const flattened = new Set<string>()
    for (const direct of memberships)
      for (let ref: string | undefined = direct; ref; ref = groups.get(ref)?.parent) flattened.add(ref)
    const entries: Record<string, DirectoryEntry> = Object.fromEntries(groups)
    return directory({ ...facts, groups: [...flattened] }, entries)(call)
  }
}

export type Document = { id: string; slug: string }

// A private document published through the core, with only the rights the test names.
export async function document(
  slug: string,
  grants: Record<string, ArtefactAccess> = {},
  { owner = 'user-author', internal = 'none' }: { owner?: string; internal?: InternalAccess } = {},
): Promise<Document> {
  if (contract === '2') {
    const held = Object.entries(grants).map(([reference, access]) => ({
      reference,
      access,
      affiliation: 'internal' as const,
    }))
    const id = await contextualDocument({
      slug,
      context: unit,
      owner,
      internalAccess: internal,
      grants: held,
      at: instance,
    })
    return { id, slug }
  }
  const files = [{ path: 'index.html', content: 'first' }]
  await publish(runtime, await delegated(owner), { slug, mode: 'replace', files })
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
  if (!id) throw new Error('Expected a published document')
  await db.prepare('UPDATE artefacts SET internal_access = ? WHERE id = ?').bind(internal, id).run()
  for (const [reference, access] of Object.entries(grants)) await grantReference(id, reference, access)
  return { id, slug }
}

// Every stored object, and every stored row but the lookup entries and what using a credential or showing
// a notice leaves.
export async function state() {
  const { results: tables } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'
      AND name NOT IN ('api_tokens', 'sessions', 'ui_flashes', 'd1_migrations') ORDER BY name`)
    .all<{ name: string }>()
  const { objects, truncated } = await runtime.env.BLOBS.list()
  if (truncated) throw new Error('Expected every object on one page')
  const rows: Record<string, unknown[]> = { objects: objects.map(({ key, etag }) => ({ key, etag })) }
  for (const { name } of tables) {
    const lookupsAside = name === 'audit_log' ? ` WHERE action <> '${lookupAuditAction}'` : ''
    rows[name] = (await db.prepare(`SELECT * FROM "${name}"${lookupsAside}`).all()).results
  }
  return rows
}

// `done`; `refused`, a definitive refusal; or `unavailable`, a temporary one the client may try again.
export type Outcome = 'done' | 'refused' | 'unavailable'
export type Client = {
  name: 'browser' | 'connection' | 'token'
  list: () => Promise<string[]>
  read: (document: Document, target?: Runtime) => Promise<Outcome>
  // An Editor's write.
  tag: (document: Document, tag: string, target?: Runtime) => Promise<Outcome>
  // What only a Manager gets: the visibility tool, or the owner's transfer link in Manage.
  manages: (document: Document) => Promise<Outcome>
}

async function pageOutcome(response: Response, done: number): Promise<Outcome> {
  await response.clone().arrayBuffer()
  if (response.status === done) return 'done'
  if (response.status === 403 || response.status === 404) return 'refused'
  if (response.status === 503 && response.headers.has('Retry-After')) return 'unavailable'
  throw new Error(`Unexpected page status ${response.status}`)
}

export async function toolOutcome(response: Response): Promise<Outcome> {
  const { isError, value } = await toolResult(response)
  if (!isError) return 'done'
  if (value.error === 'forbidden' || value.error === 'not_found') {
    expect(value.retryable).not.toBe(true)
    return 'refused'
  }
  if (value.error === 'unavailable' && value.retryable === true) return 'unavailable'
  throw new Error(`Unexpected tool error ${value.error}`)
}

type Session = { cookie: string }
export const post = (session: Session, path: string, fields: Record<string, string>, target?: Runtime) =>
  visit(
    session,
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams(fields).toString(),
    },
    target,
  )

function browserClient(session: Session): Client {
  return {
    name: 'browser',
    async list() {
      const response = await visit(session, '/artefacts')
      expect(response.status).toBe(200)
      const links = (await response.text()).matchAll(/href="\/artefacts\/([a-z0-9-]+)"/g)
      return [...new Set(Array.from(links, ([, slug]) => slug))]
    },
    read: async ({ slug }, target) =>
      pageOutcome(await visit(session, `/artefacts/${slug}`, {}, target), 200),
    tag: async ({ id, slug }, tags, target) =>
      pageOutcome(
        await post(session, `/artefacts/${slug}`, { action: 'tags', tags, artefactId: id }, target),
        303,
      ),
    async manages({ slug }) {
      const response = await visit(session, `/artefacts/${slug}`)
      const outcome = await pageOutcome(response, 200)
      const offered = (await response.text()).includes(`href="/artefacts/${slug}/owner"`)
      return outcome === 'done' && !offered ? 'refused' : outcome
    },
  }
}

export function agentClient(name: 'connection' | 'token', bearer: string): Client {
  const call = async (tool: string, args: object, target?: Runtime) =>
    toolOutcome(await mcp(bearer, tool, args, undefined, target))
  return {
    name,
    async list() {
      const { isError, value } = await toolResult(await mcp(bearer, 'list_artefacts'))
      expect(isError).toBe(false)
      return value.artefacts.map(({ slug }: { slug: string }) => slug)
    },
    read: ({ slug }, target) => call('get_artefact', { slug }, target),
    tag: ({ slug }, tag, target) => call('set_artefact_tags', { slug, tags: [tag] }, target),
    manages: ({ slug }) => call('set_visibility', { slug, visibility: 'private' }),
  }
}

// Sign-in and consent enter through the Worker, like every request of the clients.
const send = worker(environment)
export const signIn = (subject: string) => mockProvider().signedIn(send, subject)
export const sessionOf = (browser: Browser): Session => ({ cookie: browser.cookieHeader() })

export async function consent(browser: Browser, clientId?: string, through = send) {
  const connection = await authorize(through, browser, false, clientId)
  return { ...connection, ...(await tokens(await connection.exchange())) }
}

export async function createToken(browser: Browser, target?: Runtime) {
  const created = await post(sessionOf(browser), '/tokens', { action: 'create', name: 'Assistant' }, target)
  expect(created.status).toBe(200)
  const bearer = /fgt_[A-Za-z0-9_-]{43}/.exec(await created.text())?.[0]
  if (!bearer) throw new Error('Expected a token')
  return bearer
}

// The identity source that issues service tokens, whose published keys a test can rotate.
export async function identitySource() {
  const { issuer } = provider
  const published: JWK[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === `${issuer}/.well-known/openid-configuration`)
      return Response.json({
        issuer,
        jwks_uri: `${issuer}/jwks`,
        authorization_endpoint: `${issuer}/authorize`,
      })
    if (url === `${issuer}/jwks`) return Response.json({ keys: published })
    return new Response(null, { status: 404 })
  })
  return async (kid: string) => {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    published.push({ ...(await exportJWK(publicKey)), kid, alg: 'ES256' })
    return (subject: string) => {
      const now = Math.floor(Date.now() / 1000)
      return new SignJWT({})
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid })
        .setIssuer(issuer)
        .setAudience(`${manage}/mcp`)
        .setSubject(subject)
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey)
    }
  }
}

// Local rights that a fallback to standalone rules would find.
export const localAdministrator = () =>
  db
    .prepare(`UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal'
      WHERE kind = 'human'`)
    .run()

// One person on every channel: a signed-in browser, a consented MCP connection and a personal token.
export async function connect(subject: string) {
  const browser = await signIn(subject)
  const { access_token } = await consent(browser)
  return [
    browserClient(sessionOf(browser)),
    agentClient('connection', access_token),
    agentClient('token', await createToken(browser)),
  ]
}

// Runs one operation per client, in order, and names each result by its channel.
export async function each<T>(clients: Client[], operation: (client: Client) => Promise<T>) {
  const results: Record<string, T> = {}
  for (const client of clients) results[client.name] = await operation(client)
  return results
}
export const all = <T>(result: T) => ({ browser: result, connection: result, token: result })

// ADR-0002 §7, for every operation of a test: one entry per lookup, the agreed fields and nothing else.
export async function expectAgreedAudit() {
  const entries = await audits()
  const bound = entries.filter(({ detail }) => detail.confirmation !== 'unbound')
  const sent = lookups().map(({ body }) => body)
  expect(new Set(sent.map(({ operation_id }) => operation_id)).size).toBe(sent.length)
  expect(bound.map(({ detail }) => detail.operation_id).sort()).toEqual(
    sent.map(({ operation_id }) => operation_id).sort(),
  )
  for (const { at, member_id, artefact_id, detail, detail_json } of entries) {
    expect({ at, member_id, artefact_id }).toEqual({
      at: expect.any(Number),
      member_id: null,
      artefact_id: null,
    })
    expect(detail_json).not.toMatch(/grp-|Label |fgt_|affiliation|administration|scopes/)
    if (detail.confirmation === 'unbound') continue
    const [query] = sent.filter(({ operation_id }) => operation_id === detail.operation_id)
    const { kind, subject, represents } = query.actor as {
      kind: string
      subject: string
      represents?: { subject: string }
    }
    expect(detail).toEqual({
      operation_id: detail.operation_id,
      subject: { instance, subject, ...(represents && { represents: represents.subject }) },
      kind,
      operation: expect.stringMatching(/^(?:manage|mcp)\./),
      confirmation: expect.stringMatching(/^(?:confirmed|refused|unavailable)$/),
      outcome: expect.stringMatching(/^(?:allowed|denied|unavailable|failed)$/),
      // Version 2 also names the document's context and the exchange about groups or people, here none.
      ...(contract === '2' && { context: expect.toBeOneOf([unit, null]), directory: null }),
      contract_version: contract,
    })
  }
}
