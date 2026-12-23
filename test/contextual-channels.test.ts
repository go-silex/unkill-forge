import { describe, expect, it } from 'vitest'
import creation from '../docs/proposals/contextual-authority-v2/fixtures/creation.json'
import type { Runtime } from '../src/config'
import type { ContextFacts } from '../src/core/actor-confirmation'
import { manageUpload } from '../src/manage/upload'
import { db } from './actor-projection-helpers'
import { contextual, type Sent } from './contextual-operation-harness'
import {
  audits,
  runtime as delegatedV1,
  mcp,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { manage, setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// Creation through the real channels of contract version 2: MCP with a personal API token, MCP with a
// consented OAuth connection, and the Manage form. `contextual-startup.test.ts` starts it from settings.
setupStorage()
setupOidc()
setupDelegatedOperations()

type Example = {
  id: string
  engine: {
    operation: {
      input: {
        slug: string
        context?: string | string[]
        audience?: {
          internal_access?: string
          visibility?: string
          groups?: { group: string; access: string }[]
        }
      }
    }
  }
  wire: { path: string; response: { status: number; body: object } }[]
  expected: {
    outcome: string
    reason?: string
    context?: string
    after: { visibility: string; internal_access: string }
  }
}
const examples = creation as unknown as Example[]
// The two others need a second step, exercised below.
const single = examples.filter(({ id }) => id !== 'CTX-C08' && id !== 'CTX-C14')

function installed(reply: (sent: Sent) => object) {
  const { target, sent } = contextual(reply)
  const v2: Runtime = { ...target, config: { ...target.config, contractVersion: '2' } }
  return { target: v2, sent }
}
const replay = ({ wire }: Example) =>
  installed(({ path, body }) => {
    const answer = wire.find((entry) => entry.path === path)
    if (!answer) throw new Error(`Unexpected exchange ${path}`)
    const { status, body: recorded } = answer.response
    return { status, body: { ...recorded, ...body } }
  }).target
const context = (ref: string, held: Partial<ContextFacts> = {}): ContextFacts => ({
  ref,
  kind: 'unit',
  create: true,
  receive_internal: true,
  target_internal: true,
  open_identified: false,
  open_anonymous: false,
  ...held,
})
const holding =
  (...contexts: ContextFacts[]) =>
  ({ body }: Sent) => {
    const administration = { global: false, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts }
    return { body: { ...body, facts } }
  }
const down = () => ({ status: 503, body: {} })
const option = ({ ref, kind }: ContextFacts) => ({ ref, kind })
const A = context('ctx-unit-a')
const B = context('ctx-unit-b')
const north = context('ctx-agg-north', { kind: 'aggregate' })
// Attached, readable, and never disclosed as a choice.
const hidden = context('ctx-unit-hidden', { create: false })

async function connection() {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'user-2001')
  const flow = await authorize(send, person, false)
  return (await tokens(await flow.exchange())).access_token
}
const bearers = { 'API token': () => token('user-2001'), OAuth: connection }
const files = [{ path: 'index.html', content: '<p>Synthetic</p>' }]
const call = async (bearer: string, target: Runtime, name: string, args: object) =>
  toolResult(await mcp(bearer, name, args, 'tools/call', target))

const written = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM revisions ORDER BY rowid'),
      db.prepare('SELECT * FROM files ORDER BY rowid'),
      db.prepare('SELECT * FROM uploads ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
    ])
  ).map(({ results }) => results)
const stored = (slug: string) =>
  db
    .prepare(
      'SELECT context_ref, visibility, internal_access, current_revision FROM artefacts WHERE slug = ?',
    )
    .bind(slug)
    .first()

describe.each(Object.entries(bearers))('MCP creation with %s', (_, connect) => {
  it('gives every adopted creation example its outcome', async () => {
    const bearer = await connect()
    for (const [index, example] of single.entries()) {
      const { input } = example.engine.operation
      const { expected, id } = example
      const { internal_access, visibility, groups } = input.audience ?? {}
      const slug = `example-${index}`
      const before = await written()
      const { isError, value } = await call(bearer, replay(example), 'publish', {
        slug,
        files,
        ...(input.context && { context: input.context }),
        ...(input.audience && {
          audience: {
            ...(visibility && { visibility }),
            ...(internal_access && { internalAccess: internal_access }),
            ...(groups && { groups: groups.map(({ group, access }) => ({ reference: group, access })) }),
          },
        }),
      })
      if (expected.outcome !== 'allowed') {
        const error = expected.outcome === 'denied' ? 'forbidden' : 'invalid_input'
        expect({ id, isError, ...value }).toMatchObject({ id, isError: true, error, reason: expected.reason })
        expect(await written()).toEqual(before)
        continue
      }
      const { after, context: chosen } = expected
      expect({ id, isError, ...value }).toMatchObject({
        id,
        isError: false,
        revision: 1,
        context: chosen,
        audience: { visibility: after.visibility, internalAccess: after.internal_access },
      })
      expect(await stored(slug)).toEqual({
        context_ref: chosen,
        visibility: after.visibility,
        internal_access: after.internal_access,
        current_revision: 1,
      })
    }
  }, 20_000)

  it('answers a missing choice with the only choices, then creates in the one passed back', async () => {
    const bearer = await connect()
    const { target, sent } = installed(holding(A, B, north, hidden))
    const before = await written()
    const asked = await call(bearer, target, 'publish', { slug: 'field-notes', files })
    expect(asked).toMatchObject({ isError: true, value: { reason: 'context_required' } })
    expect(asked.value.contexts).toEqual([north, A, B].map(option))
    expect(await written()).toEqual(before)

    const { ref } = asked.value.contexts[2]
    const made = await call(bearer, target, 'publish', { slug: 'field-notes', files, context: ref })
    expect(made).toMatchObject({ isError: false, value: { context: 'ctx-unit-b', revision: 1 } })
    expect(sent).toHaveLength(2)
  })

  it('creates in the aggregate the person chose, even beside a sole unit', async () => {
    const bearer = await connect()
    const { target } = installed(holding(A, north))
    const publish = async (slug: string, more: object) =>
      (await call(bearer, target, 'publish', { slug, files, ...more })).value.context
    expect(await publish('chosen', { context: 'ctx-agg-north' })).toBe('ctx-agg-north')
    expect(await publish('automatic', {})).toBe('ctx-unit-a')
  })

  it('refuses a prepared choice withdrawn before publication, without moving to the unit that remains', async () => {
    const bearer = await connect()
    const bytes = new TextEncoder().encode('<p>Uploaded</p>')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const file = { path: 'index.html', size: bytes.length, sha256 }
    const both = installed(holding(A, B)).target
    const batch = { slug: 'moved', files: [file] }
    expect((await call(bearer, both, 'create_uploads', batch)).value.contexts).toEqual([A, B].map(option))
    const ready = await call(bearer, both, 'create_uploads', { ...batch, context: 'ctx-unit-a' })
    expect(ready).toMatchObject({ isError: false, value: { context: 'ctx-unit-a' } })
    const [{ url, uploadId }] = ready.value.files
    const headers = { 'content-length': String(bytes.length) }
    const put = new Request(url, { method: 'PUT', body: bytes, headers })
    expect((await manageUpload(put, new URL(url).pathname, both)).status).toBe(204)

    const upload = { slug: 'moved', files: [{ path: 'index.html', uploadId }] }
    const before = await written()
    const onlyB = installed(holding({ ...A, create: false }, B)).target
    const refused = await call(bearer, onlyB, 'publish', upload)
    expect(refused).toMatchObject({
      isError: true,
      value: { error: 'forbidden', reason: 'context_not_allowed', preparedContext: 'ctx-unit-a' },
    })
    expect(refused.value.contexts).toEqual([option(B)])
    const other = await call(bearer, onlyB, 'publish', { ...upload, context: 'ctx-unit-b' })
    expect(other).toMatchObject({ isError: true, value: { reason: 'context_not_single' } })
    expect(await written()).toEqual(before)

    // The same uploads still publish in their own context once it is available again.
    const again = await call(bearer, both, 'publish', upload)
    expect(again).toMatchObject({ isError: false, value: { context: 'ctx-unit-a' } })
  })

  it('tells an invalid choice, no possibility and an outage apart', async () => {
    const bearer = await connect()
    const before = await written()
    const attempt = async (reply: (sent: Sent) => object, more: object = {}) =>
      (await call(bearer, installed(reply).target, 'publish', { slug: 'none', files, ...more })).value
    // The sole unit never replaces an explicit choice, and an empty one is a choice.
    for (const ref of ['ctx-unknown', 'ctx-unit-hidden', 'CTX-UNIT-A', ' ctx-unit-a', ''])
      expect(await attempt(holding(A, hidden), { context: ref })).toEqual({
        error: 'forbidden',
        message: 'This context cannot be used to create a document',
        reason: 'context_not_allowed',
        contexts: [option(A)],
      })
    expect(await attempt(holding(A), { context: ['ctx-unit-a'] })).toMatchObject({
      reason: 'context_not_single',
    })
    const nowhere = await attempt(holding(hidden))
    expect(nowhere).toMatchObject({ error: 'forbidden', reason: 'no_creation_context' })
    expect(JSON.stringify(nowhere)).not.toContain('ctx-unit-hidden')
    expect(await attempt(down)).toMatchObject({ error: 'unavailable', retryable: true })
    expect(await written()).toEqual(before)
  })

  it('never asks for a context for a document that exists, nor changes its own', async () => {
    const bearer = await connect()
    const { target, sent } = installed(holding(A, B))
    await call(bearer, target, 'publish', { slug: 'kept', files, context: 'ctx-unit-a' })
    const before = await written()
    const publish = async (more: object) =>
      (await call(bearer, target, 'publish', { slug: 'kept', files, ...more })).value
    // Without a mode the caller means a new artefact.
    expect(await publish({})).toMatchObject({ error: 'conflict' })
    expect(await publish({ context: 'ctx-unit-b' })).toMatchObject({ reason: 'context_change_refused' })
    expect(await publish({ expectedRevision: 0, mode: 'merge' })).toMatchObject({ error: 'conflict' })
    expect(await written()).toEqual(before)
    expect(sent).toHaveLength(4)
  })
})

describe('the Manage preparation form', () => {
  let visitors = 0
  async function open(
    reply: (sent: Sent) => object,
    choice?: Record<string, string>,
    locale: 'en' | 'fr' = 'en',
  ) {
    const { target } = installed(reply)
    visitors += 1
    const session = await signedIn(`visitor-${visitors}`, `person-${visitors}`)
    const response = await visit(
      session,
      '/create',
      choice ? { method: 'POST', body: new URLSearchParams(choice) } : {},
      { ...target, config: { ...target.config, locale } },
    )
    return { status: response.status, html: await response.text() }
  }
  const radios = (html: string) =>
    [...html.matchAll(/<input type="radio"[^>]*>/g)].map(([input]) => [
      /value="([^"]*)"/.exec(input)?.[1],
      / checked/.test(input),
    ])

  it('offers only the choices one may make, selecting only a sole unit', async () => {
    const several = await open(holding(A, B, north, hidden))
    expect(several.status).toBe(200)
    expect(radios(several.html)).toEqual([
      ['ctx-agg-north', false],
      ['ctx-unit-a', false],
      ['ctx-unit-b', false],
    ])
    expect(several.html).not.toContain('ctx-unit-hidden')
    expect(radios((await open(holding(north))).html)).toEqual([['ctx-agg-north', false]])
    const sole = await open(holding(A, north))
    expect(radios(sole.html)).toEqual([
      ['ctx-agg-north', false],
      ['ctx-unit-a', true],
    ])
    expect(sole.html).toContain('You can create in only one unit')
  })

  it('gives the adopted examples the outcome of the other channels', async () => {
    // Those without an audience of their own, which the form does not choose, and without a list.
    for (const example of single.filter(({ id }) => /C0[1-79]|C13/.test(id))) {
      const { context: named } = example.engine.operation.input
      const session = await signedIn(`reader-${example.id}`, `user-${example.id}`)
      const body = new URLSearchParams(typeof named === 'string' ? { context: named } : {})
      const response = await visit(session, '/create', { method: 'POST', body }, replay(example))
      const html = await response.text()
      const { outcome, context: chosen, after } = example.expected
      const status = outcome === 'allowed' ? 200 : outcome === 'denied' ? 403 : 400
      expect([example.id, response.status]).toEqual([example.id, status])
      if (outcome !== 'allowed') continue
      expect(html).toContain(`<code dir="ltr">${chosen}</code>`)
      expect(html.includes('Internal access: Editor')).toBe(after.internal_access === 'editor')
    }
  })

  it('cancels from both screens onto a working page, without asking the application', async () => {
    const { target, sent } = installed(holding(A, B))
    const session = await signedIn('reader-three', 'user-three')
    const body = new URLSearchParams({ context: 'ctx-unit-a' })
    for (const init of [{}, { method: 'POST', body }]) {
      const html = await (await visit(session, '/create', init, target)).text()
      const [, href] = /href="([^"]+)">Cancel</.exec(html) ?? []
      const calls = sent.length
      const response = await visit(session, href, {}, target)
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('No context was kept')
      expect(sent).toHaveLength(calls)
    }
  })

  it('refuses a choice withdrawn since the form, and selects nothing in its place', async () => {
    const before = await written()
    const { status, html } = await open(holding(B), { context: 'ctx-unit-a' })
    expect(status).toBe(403)
    expect(html).toContain('Nothing else was chosen')
    expect(radios(html)).toEqual([['ctx-unit-b', false]])
    expect(html).not.toContain('You can create in only one unit')
    expect((await audits()).at(-1)?.detail).toMatchObject({
      operation: 'manage.prepare_creation',
      outcome: 'denied',
    })
    expect(await written()).toEqual(before)
  })

  it('tells no possibility from an outage, and keeps nothing between two visits', async () => {
    const nowhere = await open(holding(hidden))
    expect(nowhere.status).toBe(403)
    expect(nowhere.html).toContain('You cannot create a document in any context')
    const outage = await open(down)
    expect(outage.status).toBe(503)
    expect(outage.html).not.toContain('any context')

    const session = await signedIn('reader-two', 'user-two')
    const { target } = installed(holding(A, B))
    const body = new URLSearchParams({ context: 'ctx-unit-a' })
    const chosen = await visit(session, '/create', { method: 'POST', body }, target)
    expect(await chosen.text()).toContain('context (Unit):\nctx-unit-a\n')
    expect(radios(await (await visit(session, '/create', {}, target)).text())).toEqual([
      ['ctx-unit-a', false],
      ['ctx-unit-b', false],
    ])
  })

  it('shows a reference as text and passes it on unchanged', async () => {
    const odd = context(`x"><img/src=1>&amp;'`)
    const { status, html } = await open(holding(odd), { context: odd.ref })
    expect(status).toBe(200)
    expect(html).not.toContain('<img/src')
    expect(html).toContain('x&quot;&gt;&lt;img/src=1&gt;&amp;amp;&#39;')
  })

  it('speaks French', async () => {
    const { html } = await open(holding(A, B), { context: 'ctx-unit-a' }, 'fr')
    expect(html).toContain('Audience initiale')
    expect(html).toContain('dans ce contexte (Unité) :\nctx-unit-a\n')
  })
})

describe('installations of version 1 and standalone', () => {
  it('have neither the form nor a context to choose', async () => {
    const session = await signedIn('reader-one', 'user-1001')
    const body = new URLSearchParams({ context: 'ctx-unit-a' })
    const form = { method: 'POST', headers: { origin: manage }, body }
    for (const init of [{}, form]) expect((await visit(session, '/create', init)).status).toBe(404)
    expect((await standalone()('/create', { headers: { accept: 'text/html' } })).status).toBe(404)

    const listed = await mcp(await token('user-1002'), '', {}, 'tools/list', delegatedV1)
    const { result } = await listed.json<{ result: { tools: { name: string; inputSchema: object }[] } }>()
    expect(result.tools.map(({ name }) => name)).toContain('edit_file')
    const publish = result.tools.find(({ name }) => name === 'publish')
    expect(publish?.inputSchema).not.toHaveProperty('properties.context')
  })

  it('never fall back to a version 1 query under version 2', async () => {
    const { target, sent } = installed(() => ({ status: 409, body: { contract_version: '1' } }))
    const session = await signedIn('reader-one', 'user-1001')
    expect((await visit(session, '/artefacts', {}, target)).status).toBe(503)
    expect(sent.map(({ body }) => body.contract_version)).toEqual(['2'])
  })
})
