import { beforeEach, describe, expect, it, vi } from 'vitest'
import { recordGrantRevocation } from '../src/core/oauth-grants'
import { lookupAuditAction } from '../src/core/operation-audit'
import { db } from './actor-projection-helpers'
import {
  type Client,
  consent,
  createToken,
  type Document,
  document,
  person,
  post,
  SyntheticApplication,
  sessionOf,
  signIn,
  state,
  toolOutcome,
} from './conformance-fixture'
import {
  application,
  audits,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  visit,
} from './delegated-operation-harness'
import { setupStorage } from './http'
import { setupOidc } from './oidc'

// What is left of a catalogue operation that a revocation or an interruption overtakes. Three things are
// observed apart: what the document became, what was decided about the credential, and whether the lookup
// entry is stored. docs/delegated-conformance.md says what they do and do not prove.
setupStorage()
setupOidc()
setupDelegatedOperations()

const ada = 'user-ada'
type Target = typeof runtime
type Caller = {
  name: Client['name']
  list: (target?: Target) => Promise<Response>
  // The groups of the document: an operation that waits for the application twice.
  search: () => Promise<Response>
  tag: (tag: string, target?: Target) => Promise<Response>
  revoke: () => Promise<unknown>
}

let app: SyntheticApplication
let shared: Document
let callers: Caller[]
beforeEach(async () => {
  app = new SyntheticApplication({ [ada]: person(['grp-team']) })
  shared = await document('shared', { 'grp-team': 'manager' })
  const browser = await signIn(ada)
  const session = sessionOf(browser)
  const { access_token } = await consent(browser)
  const bearer = await createToken(browser)
  const agent = (name: 'connection' | 'token', secret: string, revoke: Caller['revoke']): Caller => ({
    name,
    list: (target) => mcp(secret, 'list_artefacts', {}, undefined, target),
    search: () => mcp(secret, 'list_groups', { slug: shared.slug }),
    tag: (tag, target) =>
      mcp(secret, 'set_artefact_tags', { slug: shared.slug, tags: [tag] }, undefined, target),
    revoke,
  })
  callers = [
    {
      name: 'browser',
      list: (target) => visit(session, '/artefacts', {}, target),
      search: () => visit(session, `/groups?artefact=${shared.slug}`),
      tag: (tags, target) =>
        post(session, `/artefacts/${shared.slug}`, { action: 'tags', tags, artefactId: shared.id }, target),
      revoke: () => db.prepare('UPDATE sessions SET revoked_at = 1').run(),
    },
    agent('connection', access_token, async () => {
      const grant = await db.prepare('SELECT grant_id FROM oauth_code_redemptions').first<string>('grant_id')
      await recordGrantRevocation(db, `${grant}`, Date.now())
    }),
    agent('token', bearer, () => db.prepare('UPDATE api_tokens SET revoked_at = 1').run()),
  ]
  application.calls = []
})

const tags = async () => {
  const { results } = await db.prepare('SELECT tag FROM artefact_tags').all<{ tag: string }>()
  return results.map(({ tag }) => tag)
}
const written = `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'artefact.tags'
  AND json_extract(detail_json, '$.tags') = ?`
const entries = async () =>
  (await audits()).map(({ detail: { operation_id, confirmation, outcome } }) => ({
    operation_id,
    confirmation,
    outcome,
  }))
const asked = () => application.calls.map(({ path }) => path.split('/').at(-1))
const operationIds = () => lookups().map(({ body }) => body.operation_id)

async function outcome(caller: Caller, response: Response) {
  if (caller.name !== 'browser') return toolOutcome(response)
  // A document the person cannot see is not found.
  if (response.status === 403 || response.status === 404) return 'refused'
  if (response.status === 200 || response.status === 303) return 'done'
  throw new Error(`Unexpected page status ${response.status}`)
}

// Runs `change` right before the statement that starts with `sql` and binds `value` reaches the database,
// alone or in a batch. Guarded reads are batches too, so a batch alone does not tell a write.
function before(sql: string, value: string, change: () => Promise<unknown>): Target {
  const awaited = new WeakSet<D1PreparedStatement>()
  const DB = new Proxy(db, {
    get(inner, property) {
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (statements.some((statement) => awaited.has(statement))) await change()
          return inner.batch(statements)
        }
      const found = Reflect.get(inner, property)
      if (property !== 'prepare') return typeof found === 'function' ? found.bind(inner) : found
      return (text: string) => {
        const statement = inner.prepare(text)
        if (!text.startsWith(sql)) return statement
        const bind = statement.bind.bind(statement)
        statement.bind = (...values: unknown[]) => {
          const bound = bind(...values)
          if (!values.includes(value)) return bound
          awaited.add(bound)
          const run = bound.run.bind(bound)
          bound.run = async <T>() => {
            await change()
            return run<T>()
          }
          return bound
        }
        return statement
      }
    },
  })
  return { ...runtime, env: { ...runtime.env, DB } }
}
const beforeEntry = (change: () => Promise<unknown>) =>
  before('INSERT INTO audit_log', lookupAuditAction, change)
// The first change of the batch that commits the tags: the lookup and every earlier check are done.
const beforeWrite = (change: () => Promise<unknown>) =>
  before('UPDATE artefacts SET updated_at', shared.id, change)

// A request that ends at a point of its operation: from there on, nothing of it ever runs.
function interruption() {
  const reached = Promise.withResolvers<void>()
  const never = new Promise<never>(() => {})
  return {
    stop: () => {
      reached.resolve()
      return never
    },
    // Resolves once the request has stopped; fails if it answers instead.
    stopped: (response: Promise<Response>) =>
      Promise.race([
        reached.promise.then(() => scheduler.wait(20)),
        response.then(({ status }) => {
          throw new Error(`Expected no answer, got ${status}`)
        }),
      ]),
  }
}

describe('a credential revoked while an operation waits for the application', () => {
  it.each([
    ['browser', 'actor'],
    ['browser', 'groups'],
    ['connection', 'actor'],
    ['connection', 'groups'],
    ['token', 'actor'],
    ['token', 'groups'],
  ])('ends the %s alone, after the %s answer', async (name, moment) => {
    // The catalogue waits for the actor only; the group search also for the groups.
    const operation = moment === 'actor' ? 'list' : 'search'
    for (const caller of callers) expect(await outcome(caller, await caller[operation]())).toBe('done')
    const exchange = moment === 'actor' ? ['actor'] : ['actor', 'groups']
    expect(asked()).toEqual([...exchange, ...exchange, ...exchange])
    const known = (await entries()).length
    const [caller] = callers.filter((candidate) => candidate.name === name)

    application.calls = []
    application.during = async ({ path }) => {
      if (path.endsWith(`/${moment}`)) await caller.revoke()
    }
    const refused = await caller[operation]()
    application.during = undefined
    const text = await refused.clone().text()
    expect(await outcome(caller, refused)).toBe('refused')
    expect(text).not.toMatch(/shared|Label/)
    // One attempt. The facts were confirmed; the credential decided.
    expect(asked()).toEqual(exchange)
    expect((await entries()).slice(known)).toEqual([
      { operation_id: operationIds()[0], confirmation: 'confirmed', outcome: 'denied' },
    ])

    // The ended credential no longer reaches the application; the person's other ones still do.
    application.calls = []
    expect((await caller.list()).status).toBe(name === 'browser' ? 302 : 401)
    expect(application.calls).toEqual([])
    for (const other of callers)
      if (other !== caller)
        expect([other.name, await outcome(other, await other.list())]).toEqual([other.name, 'done'])
  })

  it('writes nothing', async () => {
    for (const caller of callers) {
      expect(await outcome(caller, await caller.tag('kept'))).toBe('done')
      const known = (await entries()).length
      application.during = async () => {
        application.during = undefined
        await caller.revoke()
      }
      expect([caller.name, await outcome(caller, await caller.tag('late'))]).toEqual([caller.name, 'refused'])
      expect(await tags()).toEqual(['kept'])
      expect((await entries()).slice(known)).toMatchObject([{ confirmation: 'confirmed', outcome: 'denied' }])
    }
  })
})

it('a credential revoked right before the commit writes nothing', async () => {
  for (const caller of callers) {
    application.calls = []
    const known = (await entries()).length
    expect([
      caller.name,
      await outcome(caller, await caller.tag('late', beforeWrite(caller.revoke))),
    ]).toEqual([caller.name, 'refused'])
    expect(await tags()).toEqual([])
    expect((await entries()).slice(known)).toEqual([
      { operation_id: operationIds()[0], confirmation: 'confirmed', outcome: 'denied' },
    ])
  }
})

describe('an operation interrupted before its lookup entry', () => {
  it('keeps its committed write without an entry, and nothing replays it', async () => {
    for (const caller of callers) {
      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      application.calls = []
      const known = await entries()
      const { stop, stopped } = interruption()
      await stopped(caller.tag(`by-${caller.name}`, beforeEntry(stop)))
      expect([caller.name, await tags()]).toEqual([caller.name, [`by-${caller.name}`]])
      // The write keeps its own entry, stored with it.
      expect(
        await db
          .prepare(written)
          .bind(JSON.stringify([`by-${caller.name}`]))
          .first('n'),
      ).toBe(1)
      expect(lookups()).toHaveLength(1)
      expect(await entries()).toEqual(known)

      // A deliberate retry is another operation, whose entry says nothing of the first.
      const left = await state()
      expect(await outcome(caller, await caller.list())).toBe('done')
      expect(await state()).toEqual(left)
      expect(await outcome(caller, await caller.tag('again'))).toBe('done')
      const [interrupted, listed, retried] = operationIds()
      expect(lookups()).toHaveLength(3)
      expect((await entries()).slice(known.length)).toEqual([
        { operation_id: listed, confirmation: 'confirmed', outcome: 'allowed' },
        { operation_id: retried, confirmation: 'confirmed', outcome: 'allowed' },
      ])
      expect(new Set([interrupted, listed, retried]).size).toBe(3)

      // The earlier confirmation serves no later operation.
      app.member(ada, ({ memberships }) => memberships.clear())
      expect(await outcome(caller, await caller.tag('late'))).toBe('refused')
      expect(await tags()).toEqual(['again'])
    }
  })

  it('leaves no lookup entry either before its write, which is then not made', async () => {
    for (const caller of callers) {
      application.calls = []
      const before = await state()
      const known = await entries()
      const { stop, stopped } = interruption()
      await stopped(caller.tag('never', beforeWrite(stop)))
      expect([caller.name, await state()]).toEqual([caller.name, before])
      expect(lookups()).toHaveLength(1)
      expect(await entries()).toEqual(known)
    }
  })

  it('answers no page', async () => {
    for (const caller of callers) {
      const known = await entries()
      const { stop, stopped } = interruption()
      await stopped(caller.list(beforeEntry(stop)))
      expect(await entries()).toEqual(known)
    }
  })
})

it('a credential revoked between the committed write and its entry loses neither', async () => {
  for (const caller of callers) {
    application.calls = []
    const known = (await entries()).length
    const tag = `by-${caller.name}`
    expect(await outcome(caller, await caller.tag(tag, beforeEntry(caller.revoke)))).toBe('done')
    expect(await tags()).toEqual([tag])
    expect((await entries()).slice(known)).toEqual([
      { operation_id: operationIds()[0], confirmation: 'confirmed', outcome: 'allowed' },
    ])
    expect((await caller.list()).status).toBe(caller.name === 'browser' ? 302 : 401)
    expect(lookups()).toHaveLength(1)
  }
})

describe('an operation whose lookup entry cannot be stored', () => {
  let known: Awaited<ReturnType<typeof entries>>
  beforeEach(async () => {
    known = await entries()
    await db
      .prepare(`CREATE TRIGGER refuse_entry BEFORE INSERT ON audit_log WHEN NEW.action = '${lookupAuditAction}'
        BEGIN SELECT RAISE(ABORT, 'refused'); END`)
      .run()
  })

  it('still reports its committed write and logs the loss under its ID only', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const caller of callers) {
      application.calls = []
      logged.mockClear()
      const tag = `by-${caller.name}`
      expect([caller.name, await outcome(caller, await caller.tag(tag))]).toEqual([caller.name, 'done'])
      expect(await tags()).toEqual([tag])
      expect(lookups()).toHaveLength(1)
      expect(logged.mock.calls).toEqual([['Forge lookup audit unavailable', operationIds()[0], 'Error']])
    }
    expect(await entries()).toEqual(known)
  })

  it('never turns a refusal into a success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    app.member(ada, ({ memberships }) => memberships.clear())
    const before = await state()
    for (const caller of callers) {
      application.calls = []
      const response = await caller.tag('late')
      // An internal error replaces the refusal: the client does not learn which decision was taken.
      if (caller.name === 'browser')
        expect([response.status, response.headers.get('Retry-After')]).toEqual([503, null])
      else expect(await response.json()).toMatchObject({ error: { code: -32603 } })
      expect(lookups()).toHaveLength(1)
    }
    expect(await state()).toEqual(before)
    expect(await entries()).toEqual(known)
  })
})
