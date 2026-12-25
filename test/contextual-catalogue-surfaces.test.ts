import { isDeepStrictEqual } from 'node:util'
import { HonoRequest } from 'hono/request'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuration, type Env, type Runtime } from '../src/config'
import { manageUi } from '../src/manage/ui'
import { db } from './actor-projection-helpers'
import { consent, createToken, state } from './conformance-fixture'
import { contextualDocument, type DocumentSeed } from './contextual-documents'
import { audited, contextual, scenarios } from './contextual-operation-harness'
import { type Example, replaying } from './contextual-replay'
import { admit, audits, mcp, toolResult } from './delegated-operation-harness'
import { type Browser, type Handle, manage, navigation, read, setupStorage, runtime as start } from './http'
import { mockProvider, setupOidc } from './oidc'

// CTX-A22 on an engine whose surfaces offer no filter by context (joint amendment 3). Two separate facts:
// the actor's exchange of the example, played for real without any filter; and the absence of the filter
// from every catalogue and search surface, observed. Neither counts as a filter that passed.
setupStorage()
setupOidc()
afterEach(() => vi.restoreAllMocks())

const named = (id: string) => scenarios.find((one) => one.id === id) as unknown as Example
const example = named('CTX-A22')
// The adopted unfiltered page of the same documents, facts and person: the oracle of the unfiltered rows.
const unfiltered = named('CTX-A21')
const ranks = ({ expected }: Example) =>
  Object.fromEntries((expected.rows ?? []).map(({ artefact, rank }) => [artefact, rank]))
// One entry per line, so that a repeated one shows.
type Line = { slug: string; access: string }
const lines = (artefacts: unknown) => (artefacts as Line[]).map(({ slug, access }) => [slug, access]).sort()
const authorized = Object.entries(ranks(unfiltered)).sort()

const rowsOf = (html: string) =>
  html
    .split('<tr data-artefact-id=')
    .slice(1)
    .map((row) => /forge-catalogue-title" href="\/view\/([^"/?#]+)/.exec(row)?.[1])
    .sort()
// The text a reader gets, as the parser finds it: every node but those of scripts and styles.
async function plain(html: string) {
  const pieces: string[] = []
  let piece = ''
  let unread = false
  await new HTMLRewriter()
    .on('script, style', {
      element(element) {
        unread = true
        element.onEndTag(() => {
          unread = false
        })
      },
    })
    .onDocument({
      text({ text, lastInTextNode }) {
        if (!unread) piece += text
        if (!lastInTextNode) return
        if (piece.trim()) pieces.push(piece.trim())
        piece = ''
      },
    })
    .transform(new Response(html))
    .text()
  return pieces.join(' ')
}

describe('CTX-A22, the exchange of its actor without a filter', () => {
  it('starts from the documents, facts and person of CTX-A21', () => {
    expect(example.engine.before).toEqual(unfiltered.engine.before)
    expect(example.engine.operation.actor).toEqual(unfiltered.engine.operation.actor)
    const facts = ({ wire }: Example) => wire[0].response.body?.facts
    expect(facts(example)).toEqual(facts(unfiltered))
    // The rows the example keeps are a strict part of the authorized ones, each with the same rank.
    expect(ranks(unfiltered)).toMatchObject(ranks(example))
    expect(Object.keys(ranks(example)).length).toBeLessThan(Object.keys(ranks(unfiltered)).length)
  })

  it.for(['browser', 'token'] as const)('%s', async (channel, { task }) => {
    const operate = await replaying(example)
    const { answer, asked, conforming, acting, audit, untouched } = await operate(channel)
    const now = await state()
    const same = isDeepStrictEqual(now, untouched)
    const rows = answer.channel === 'browser' ? rowsOf(answer.page) : lines(answer.value.artefacts)
    Object.assign(task.meta, {
      id: 'CTX-A22',
      step: 'actor exchange, no filter sent',
      channel,
      operation: 'catalogue.page',
      expected: { wire: example.wire, rows: unfiltered.expected.rows, audit: example.expected.audit },
      observed: {
        exchanges: asked,
        rows,
        audit: audit.map(({ operation, outcome, context, directory }) => ({
          operation,
          outcome,
          context,
          directory,
        })),
        state: same ? 'unchanged' : 'changed',
      },
    })
    // Exact bodies: actor, instance and operation, and nothing about a filter.
    expect(asked).toEqual(conforming)
    expect(asked).toHaveLength(1)
    expect(Object.keys(asked[0].body).sort()).toEqual([
      'actor',
      'contract_version',
      'instance',
      'operation_id',
    ])
    expect(JSON.stringify(asked)).not.toMatch(/filter|ctx-unit/)
    expect(rows).toEqual(channel === 'browser' ? authorized.map(([slug]) => slug) : authorized)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      operation_id: asked[0].body.operation_id,
      ...audited(acting),
      outcome: 'allowed',
      context: null,
      directory: null,
    })
    expect(same).toBe(true)
  })
})

// What a filter by context could be called, and how a client could write its list.
const names = [
  ...['filter_contexts', 'filter_contexts[]', 'filterContexts', 'filter_context', 'filter', 'filters'],
  ...['contexts', 'contexts[]', 'context', 'context_ref', 'contextRef', 'context_refs', 'ctx', 'in'],
  ...['unit', 'units', 'team', 'teams', 'agency', 'agencies', 'scope', 'scopes', 'space', 'workspace'],
]
const wanted = ['ctx-unit-b', 'ctx-unit-z']
const spellings = (name: string) => [
  new URLSearchParams(wanted.map((value) => [name, value])),
  new URLSearchParams([[name, wanted.join(',')]]),
  new URLSearchParams([[name, JSON.stringify(wanted)]]),
]
const suspicious = /context|ctx|unit|agenc|team|scope|space|filter/i

type Observed<T> = { result: T; reads: string[]; sql: string[]; values: string; exchanges: string }
type Installation = {
  send: Handle
  target: Runtime
  provider: { signedIn: (send: Handle, subject: string) => Promise<Browser> }
  observe: <T>(act: () => Promise<T>) => Promise<Observed<T>>
}
// One installation of contract version 2 that records what a request reads, asks and binds.
async function installation(documents: DocumentSeed[]): Promise<Installation> {
  const [{ response }] = example.wire
  const { target, sent } = contextual(({ path, body }) => {
    const {
      actor,
      search,
      describe: described,
      ...echo
    } = body as Record<string, unknown> & {
      actor: { subject: string; represents?: { subject: string } }
      search?: object
      describe?: (string | object)[]
    }
    const answer = { ...echo, actor }
    if (path.endsWith('/actor')) {
      const subject = actor.represents?.subject ?? actor.subject
      const { facts } = response.body as unknown as { facts: object }
      const administration = { global: subject === 'user-9001', scopes: [] }
      return { body: { ...answer, facts: { ...facts, administration } } }
    }
    const kind = path.split('/').at(-1) as string
    if (search) return { body: { ...answer, [kind]: [], next_cursor: null } }
    const entries = described?.map((one) =>
      typeof one === 'string'
        ? { ref: one, discoverable: false, active: true }
        : { ...one, discoverable: true, known: true, eligible_owner: true, label: 'Synthetic person' },
    )
    return { body: { ...answer, [kind]: entries } }
  })
  const trace: { sql: string; values: unknown[] }[] = []
  const DB = new Proxy(db, {
    get(inner, property) {
      const value = Reflect.get(inner, property)
      if (property !== 'prepare') return typeof value === 'function' ? value.bind(inner) : value
      return (sql: string) => {
        const statement = inner.prepare(sql)
        const entry = { sql, values: [] as unknown[] }
        trace.push(entry)
        const bind = statement.bind.bind(statement)
        statement.bind = (...values: unknown[]) => {
          entry.values = values
          return bind(...values)
        }
        return statement
      }
    },
  })
  const env = { ...target.env, DB, PUBLIC_INDEX: 'true' } as Env
  expect(configuration(env)?.contractVersion).toBe('2')
  const admitted = admit(env)
  const send = start(env)
  const provider = mockProvider()
  for (const seed of documents) await contextualDocument(seed)

  const readNames = new Set<string>()
  for (const method of ['get', 'getAll', 'has'] as const) {
    const original = URLSearchParams.prototype[method] as (name: string) => unknown
    vi.spyOn(URLSearchParams.prototype, method).mockImplementation(function (
      this: URLSearchParams,
      name: string,
    ) {
      readNames.add(name)
      return original.call(this, name) as never
    })
  }
  const query = HonoRequest.prototype.query as (this: HonoRequest, name?: string) => unknown
  vi.spyOn(HonoRequest.prototype, 'query').mockImplementation(function (this: HonoRequest, name?: string) {
    readNames.add(name ?? '*')
    return query.call(this, name) as never
  })
  // Identifiers and clocks of one request; everything else must repeat.
  const masked = (value: unknown) =>
    JSON.stringify(value)
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
      .replace(/\bop-[\w-]{43}/g, '<operation>')
      .replace(/(?<![\w-])[\w-]{43}(?![\w-])/g, '<random>')
      .replace(/\b1\d{12}\b/g, '<time>')
  async function observe<T>(act: () => Promise<T>): Promise<Observed<T>> {
    trace.length = 0
    readNames.clear()
    const from = sent.length
    const result = await act()
    return {
      result,
      reads: [...readNames].sort(),
      sql: trace.map(({ sql }) => sql),
      values: masked(trace.map(({ values }) => values)),
      exchanges: masked(sent.slice(from)),
    }
  }
  return { send, target: admitted, provider, observe }
}

const seeds = example.engine.before.artefacts.map(
  ({ id, context, owner, visibility, internal_access: internalAccess, grants }): DocumentSeed => ({
    slug: id,
    context,
    owner: owner.subject,
    visibility,
    internalAccess,
    grants: grants.map(({ group, affiliation, access }) => ({ reference: group, affiliation, access })),
  }),
)
type Ask = (path: string) => Promise<Response>
type Seen = { status: number; text: string; rows: unknown[]; slugs: string[]; controls: string[] }

async function page(ask: Ask, path: string): Promise<Seen> {
  const response = await ask(path)
  const html = await response.text()
  return {
    status: response.status,
    text: await plain(html),
    rows: rowsOf(html),
    slugs: [...new Set(Array.from(html.matchAll(/(?:art|pub|gone)-[ab]-[a-z]+/g), ([slug]) => slug))].sort(),
    controls: [
      ...new Set([
        ...Array.from(
          html.matchAll(/<(?:input|select|textarea|button)\b[^>]*\bname="([^"]+)"/g),
          ([, n]) => n,
        ),
        ...Array.from(html.matchAll(/(?:href|action)="[^"?]*\?([^"#]*)/g), ([, search]) => [
          ...new URLSearchParams(search.replaceAll('&amp;', '&')).keys(),
        ]).flat(),
      ]),
    ].sort(),
  }
}

const adding = (path: string, extra: URLSearchParams) => `${path}${path.includes('?') ? '&' : '?'}${extra}`

const member = [
  '/artefacts',
  '/artefacts?view=list',
  '/artefacts?sort=title',
  '/artefacts?q=art',
  '/artefacts?visibility=private',
  '/artefacts?favourites=1',
  '/',
  '/groups?artefact=art-b-avery&artefactId=:id&query=label',
  '/groups/team',
  '/links',
  '/links/none',
  '/create',
  '/create/cancelled',
  '/tokens',
  '/connections',
  '/connect',
  '/account',
  '/artefacts/art-b-avery',
  '/artefacts/art-b-avery/access',
  '/artefacts/art-b-avery/owner?query=syn',
  '/artefacts/art-b-avery/share-links/none',
  '/view/art-b-avery',
  '/view/art-b-avery/notes?revision=1',
  '/view/art-b-avery/comments',
]
const administrator = [
  '/artefacts',
  '/admin/members',
  '/admin/bots',
  '/admin/deleted',
  '/admin/owners',
  '/admin/redirects',
  '/admin/access-reset',
  '/links',
]
// These list nothing: a person who is not signed in yet has no catalogue to filter.
const entrances = ['/login', '/invite/:token']
// What each kind of surface records: the filtering step of the example does not apply there. This is neither
// a success nor a skipped test, and a filter that some surface accepted would fail the test instead.
const inapplicable = (task: { meta: object }, surface: string) =>
  Object.assign(task.meta, {
    id: 'CTX-A22',
    step: 'filter by contexts',
    channel: surface,
    operation: 'catalogue.page',
    result: 'not_applicable',
    expected: { filter: example.engine.operation.input, rows: example.expected.rows },
  })

describe('CTX-A22, whether any surface accepts a filter by context', () => {
  it('asks every page that Manage serves', () => {
    const asked = [...member, ...administrator].map((path) => path.split('?')[0])
    const served = manageUi.routes.filter(({ method }) => method !== 'POST').map(({ path }) => path)
    const matching = (route: string) => new RegExp(`^${route.replaceAll(/:\w+/g, '[^/]+')}$`)
    const missing = served.filter((route) => !asked.some((path) => matching(route).test(path)))
    expect([...new Set(missing)]).toEqual(entrances)
  })
  async function probe(forge: Installation, who: string, ask: Ask, paths: string[]) {
    const card: object[] = []
    for (const path of paths) {
      await page(ask, path) // A first visit may settle a session or a cursor of its own.
      const plainVisit = await forge.observe(() => page(ask, path))
      // A page already malformed would refuse every probe and show nothing.
      expect(plainVisit.result.status, path).not.toBe(400)
      let probes = 0
      const accepted: object[] = []
      const refused: string[] = []
      for (const name of names)
        for (const extra of spellings(name)) {
          probes++
          const seen = await forge.observe(() => page(ask, adding(path, extra)))
          if (seen.result.status === 400) {
            refused.push(name)
            continue
          }
          // A reference no fact names: only the request could bring it to a statement or to the application.
          expect(`${seen.values}${seen.exchanges}`, `${path} ${extra}`).not.toContain('ctx-unit-z')
          const pick = ({ result, sql, values, exchanges }: Observed<Seen>) => ({
            rows: result.rows,
            slugs: result.slugs,
            status: result.status,
            text: result.text,
            sql,
            values,
            exchanges,
          })
          const [one, other] = [pick(plainVisit), pick(seen)]
          const differing = (Object.keys(one) as (keyof typeof one)[]).filter(
            (key) => !isDeepStrictEqual(one[key], other[key]),
          )
          if (differing.length)
            accepted.push({
              query: `${extra}`,
              ...Object.fromEntries(differing.map((key) => [key, [one[key], other[key]]])),
            })
        }
      const { status, slugs, controls } = plainVisit.result
      card.push({
        who,
        path: path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>'),
        status,
        slugs,
        controls,
        reads: plainVisit.reads,
        probes,
        refused: [...new Set(refused)],
        accepted,
      })
      expect(accepted, `${who} ${path}`).toEqual([])
      expect(
        plainVisit.reads.filter((name) => suspicious.test(name)),
        path,
      ).toEqual([])
    }
    return card
  }

  it('no page of a member does', { timeout: 240_000 }, async ({ task }) => {
    inapplicable(task, 'pages of a member')
    const forge = await installation(seeds)
    const browser = await forge.provider.signedIn(forge.send, 'user-2001')
    const ask: Ask = (path) => browser.request(path, { headers: navigation })
    const id = await db.prepare("SELECT id FROM artefacts WHERE slug = 'art-b-avery'").first('id')
    const before = await state()
    const paths = member.map((path) => path.replace(':id', `${id}`))
    const card = await probe(forge, 'member', ask, paths)
    Object.assign(task.meta, { surfaces: card })
    expect(await state()).toEqual(before)
    // The same comparison does see the filters that exist, so it would see one by context.
    const all = await page(ask, '/artefacts')
    expect(all.status).toBe(200)
    expect(all.rows).toEqual(Object.keys(ranks(unfiltered)).sort())
    // The text compared holds what the page says, and none of its scripts or styles.
    expect(all.text).toContain('art-b-avery')
    expect(all.text).not.toMatch(/\bfunction\b|addEventListener|:root/)
    expect(all.controls.filter((name) => suspicious.test(name))).toEqual([])
    const narrowed = await forge.observe(() => page(ask, '/artefacts?q=art-b'))
    expect(narrowed.result.rows).toEqual(['art-b-avery', 'art-b-internal'])
    expect((await page(ask, '/artefacts?visibility=public')).rows).toEqual([])
    // No existing filter takes a reference to a context for one: none returns the documents of that context.
    for (const name of ['q', 'tag', 'group'])
      expect((await page(ask, `/artefacts?${name}=ctx-unit-b`)).rows, name).toEqual([])
    Object.assign(task.meta, {
      controls: { unfiltered: all.rows, 'q=art-b': narrowed.result.rows, 'q|tag|group=ctx-unit-b': [] },
    })
  })

  it('no page of an administrator, public page or HTTP API does', { timeout: 240_000 }, async ({ task }) => {
    inapplicable(task, 'pages of an administrator, public pages and HTTP API')
    const open = { visibility: 'public', internalAccess: 'reader', owner: 'user-2002' } as const
    const forge = await installation([
      ...seeds,
      { slug: 'pub-a-open', context: 'ctx-unit-a', ...open },
      { slug: 'pub-b-open', context: 'ctx-unit-b', ...open },
      { slug: 'gone-a-one', context: 'ctx-unit-a', ...open },
      { slug: 'gone-b-one', context: 'ctx-unit-b', ...open },
    ])
    await db.prepare("UPDATE artefacts SET deleted_at = 2 WHERE slug LIKE 'gone-%'").run()
    const browser = await forge.provider.signedIn(forge.send, 'user-9001')
    const ask: Ask = (path) => browser.request(path, { headers: navigation })
    const administration = await probe(forge, 'administrator', ask, administrator)
    const anonymous: Ask = (path) => forge.send(new URL(path, read), { headers: navigation })
    const gallery = await probe(forge, 'anonymous', anonymous, ['/?view=grid', '/?view=list', '/?q=open'])
    const api: Ask = (path) => forge.send(new URL(path, manage), { headers: { accept: 'application/json' } })
    const http = await probe(forge, 'HTTP API', api, ['/api/directory/team/groups', '/api/artefacts'])
    const card = [...administration, ...gallery, ...http] as {
      path: string
      slugs: string[]
      status: number
    }[]
    Object.assign(task.meta, { surfaces: card })
    const slugs = (path: string) => card.find((one) => one.path === path)?.slugs
    expect(slugs('/admin/deleted')).toEqual(['gone-a-one', 'gone-b-one'])
    expect(slugs('/admin/owners')).toEqual(expect.arrayContaining(['art-a-blake', 'art-b-avery']))
    expect(slugs('/?view=grid')).toEqual(['pub-a-open', 'pub-b-open'])
    // Neither exists for an installation the application decides for: there is no HTTP list to filter.
    expect(card.slice(-2).map(({ status }) => status)).toEqual([404, 404])
  })

  it('no MCP tool does', { timeout: 120_000 }, async ({ task }) => {
    inapplicable(task, 'MCP tools')
    const forge = await installation(seeds)
    const browser = await forge.provider.signedIn(forge.send, 'user-2001')
    const token = await createToken(browser, forge.target)
    const { access_token: connection } = await consent(browser, undefined, forge.send)
    const listing = await mcp(token, '', {}, 'tools/list', forge.target)
    type Schema = { properties?: Record<string, Schema>; additionalProperties?: unknown; items?: Schema }
    const { result } = await listing.json<{ result: { tools: { name: string; inputSchema: Schema }[] } }>()
    const suspects: string[] = []
    const walk = (at: string, schema: Schema) => {
      if (schema.items) walk(`${at}[]`, schema.items)
      for (const [name, inner] of Object.entries(schema.properties ?? {})) {
        if (suspicious.test(name)) suspects.push(`${at}.${name}`)
        walk(`${at}.${name}`, inner)
      }
    }
    for (const { name, inputSchema } of result.tools) {
      expect(inputSchema.additionalProperties, name).toBe(false)
      walk(name, inputSchema)
    }
    const schemas = Object.fromEntries(
      result.tools.map(({ name, inputSchema }) => [name, Object.keys(inputSchema.properties ?? {})]),
    )
    const slug = 'art-b-avery'
    const valid: Record<string, object> = {
      list_artefacts: {},
      list_groups: { slug },
      list_comments: { slug },
      list_revisions: { slug },
      list_short_links: {},
      list_share_links: { slug },
      list_short_link_visits: { code: 'none' },
    }
    const lists = result.tools.map(({ name }) => name).filter((name) => /list|search|find/.test(name))
    Object.assign(task.meta, { schemas, suspects, lists })
    const before = await state()
    const calls: object[] = []
    for (const [client, bearer] of Object.entries({ token, connection }))
      for (const name of lists) {
        const args = valid[name] ?? {}
        const open = await toolResult(await mcp(bearer, name, args, 'tools/call', forge.target))
        const refused: string[] = []
        for (const extra of names)
          for (const value of [wanted, [wanted[0]], wanted.join(','), wanted[0]]) {
            const audited = (await audits()).length
            const { isError, value: told } = await toolResult(
              await mcp(bearer, name, { ...args, [extra]: value }, 'tools/call', forge.target),
            )
            expect([isError, told.error], `${name} ${extra}`).toEqual([true, 'invalid_input'])
            expect(await audits()).toHaveLength(audited)
            refused.push(extra)
          }
        calls.push({
          client,
          name,
          args,
          unfiltered: open.isError ? open.value : 'allowed',
          refused: refused.length,
        })
        if (name === 'list_artefacts') {
          expect(lines(open.value.artefacts)).toEqual(authorized)
          for (const filter of ['query', 'tag', 'group']) {
            const told = await toolResult(
              await mcp(bearer, name, { [filter]: 'ctx-unit-b' }, 'tools/call', forge.target),
            )
            expect([told.isError, told.value.artefacts], filter).toEqual([false, []])
          }
        }
      }
    Object.assign(task.meta, { calls })
    expect(await state()).toEqual(before)
    expect(schemas.list_artefacts.sort()).toEqual(['cursor', 'group', 'query', 'tag', 'tags'])
    // A context is one target of a creation, never a list; a comment's scope is who may read its thread.
    expect(suspects.filter((at) => /^list_artefacts|^list_groups|^list_short/.test(at))).toEqual([])
    expect(lists.sort()).toEqual(Object.keys(valid).sort())
  })
})
