import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../src/config'
import { publish } from '../src/core/artefacts'
import { providerDeadlineMs } from '../src/core/provider-client'
import { db, delegated } from './actor-projection-helpers'
import {
  agentClient,
  all,
  type Client,
  connect,
  consent,
  createToken,
  type Document,
  document,
  each,
  expectAgreedAudit,
  localAdministrator,
  person,
  SyntheticApplication,
  signIn,
  state,
} from './conformance-fixture'
import {
  type Answer,
  application,
  audits,
  type Call,
  contract,
  lookups,
  mcp,
  putUpload,
  racing,
  runtime,
  setupDelegatedOperations,
  sha256,
  toolResult,
} from './delegated-operation-harness'
import { setupStorage } from './http'
import { setupOidc } from './oidc'

// The scenarios of ADR-0002 §10 on every channel: a signed-in browser on Manage, a consented MCP
// connection and a personal token. docs/delegated-conformance.md maps each criterion to its proof.
setupStorage()
setupOidc()
setupDelegatedOperations()
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await expectAgreedAudit()
})

const ada = 'user-ada'
const levels = ['grp-team', 'grp-division', 'grp-organization']
const tagsOf = async ({ id }: Document) =>
  (
    await db
      .prepare('SELECT tag FROM artefact_tags WHERE artefact_id = ? ORDER BY tag')
      .bind(id)
      .all<{ tag: string }>()
  ).results.map(({ tag }) => tag)
const ownerOf = ({ id }: Document) =>
  db.prepare('SELECT owner_id FROM artefacts WHERE id = ?').bind(id).first<string>('owner_id')
const lastOutcomes = async (count: number) =>
  (await audits()).slice(-count).map(({ detail }) => detail.outcome)

describe('a committed withdrawal', () => {
  it.each(levels)('of %s ends what only it gave, in open sessions and credentials', async (level) => {
    const app = new SyntheticApplication({ [ada]: person([level, 'grp-guild']) })
    const only = await document('only', { [level]: 'manager' })
    const kept = await document('kept', { [level]: 'manager', 'grp-guild': 'editor' })
    const clients = await connect(ada)
    expect(await each(clients, (client) => client.tag(only, `by-${client.name}`))).toEqual(all('done'))

    const withdrawal = app.begin()
    withdrawal.people.get(ada)?.memberships.delete(level)
    expect(await each(clients, (client) => client.tag(only, 'open'))).toEqual(all('done'))
    withdrawal.commit()

    const before = await state()
    expect(await each(clients, (client) => client.tag(only, 'late'))).toEqual(all('refused'))
    expect(await each(clients, (client) => client.read(only))).toEqual(all('refused'))
    expect(await lastOutcomes(6)).toEqual(Array(6).fill('denied'))
    expect(await each(clients, (client) => client.list())).toEqual(all(['kept']))
    expect(await state()).toEqual(before)
    expect(await each(clients, (client) => client.tag(kept, `by-${client.name}`))).toEqual(all('done'))
  })

  it('also reaches the rights a team had from the groups above it', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const above = await document('above', { 'grp-organization': 'editor' })
    const own = await document('own', { 'grp-division': 'editor' })
    const clients = await connect(ada)
    expect(await each(clients, (client) => client.tag(above, 'before'))).toEqual(all('done'))
    app.change(({ groups }) => groups.set('grp-division', { label: 'Label division' }))
    expect(await each(clients, (client) => client.tag(above, 'after'))).toEqual(all('refused'))
    expect(await each(clients, (client) => client.tag(own, 'after'))).toEqual(all('done'))
    expect(await tagsOf(above)).toEqual(['before'])
  })
})

it('a rolled-back withdrawal never shows, during or after its transaction', async () => {
  const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
  const shared = await document('shared', { 'grp-team': 'editor' })
  const clients = await connect(ada)
  const withdrawal = app.begin()
  withdrawal.people.get(ada)?.memberships.clear()
  withdrawal.people.delete(ada)
  expect(await each(clients, (client) => client.tag(shared, 'during'))).toEqual(all('done'))
  withdrawal.rollback()
  expect(await each(clients, (client) => client.tag(shared, 'after'))).toEqual(all('done'))
  expect(await each(clients, (client) => client.list())).toEqual(all(['shared']))
  expect(await tagsOf(shared)).toEqual(['after'])
})

describe('an operation in flight', () => {
  it('finishes with its own decision, which serves neither a retry nor the next operation', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    for (const client of await connect(ada)) {
      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      const start = lookups().length
      let withdrawn = false
      // The write stops at its batch, after its decision, until the withdrawal is committed.
      const held = racing(
        async () => {
          app.member(ada, ({ memberships }) => memberships.clear())
          withdrawn = true
        },
        () => lookups().length === start + 1,
      )
      const tag = `by-${client.name}`
      expect([client.name, await client.tag(shared, tag, held)]).toEqual([client.name, 'done'])
      expect(withdrawn).toBe(true)
      expect(await tagsOf(shared)).toEqual([tag])

      const before = await state()
      expect(await client.tag(shared, tag)).toBe('refused')
      expect(await client.read(shared)).toBe('refused')
      expect(await state()).toEqual(before)
      expect(lookups()).toHaveLength(start + 3)
      expect(await lastOutcomes(3)).toEqual(['allowed', 'denied', 'denied'])
    }
  })

  it('reads under the answer it was given, and a slow answer tells what is committed by then', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'reader' })
    const withdraw = () => app.member(ada, ({ memberships }) => memberships.clear())
    for (const client of await connect(ada)) {
      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      application.answer = (call) => {
        const answer = app.answer(call)
        // Committed once the actor lookup is answered, before Forge reads the document.
        withdraw()
        return answer
      }
      expect([client.name, await client.read(shared)]).toEqual([client.name, 'done'])
      application.answer = app.answer
      expect(await client.read(shared)).toBe('refused')

      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      application.during = async () => {
        application.during = undefined
        withdraw()
      }
      expect(await client.read(shared)).toBe('refused')
    }
  })
})

describe('a publication after its preparation', () => {
  it.each(['connection', 'token'] as const)('needs its own decision on a %s', async (kind) => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    await document('deck', { 'grp-team': 'editor' })
    const browser = await signIn(ada)
    const bearer = kind === 'token' ? await createToken(browser) : (await consent(browser)).access_token
    const body = 'second'
    const prepared = await toolResult(
      await mcp(bearer, 'create_uploads', {
        slug: 'deck',
        files: [{ path: 'index.html', size: body.length, sha256: await sha256(body) }],
      }),
    )
    const [{ url, uploadId }] = prepared.value.files
    expect(await putUpload(url, body)).toBe(204)

    app.member(ada, ({ memberships }) => memberships.clear())
    const files = [{ path: 'index.html', uploadId }]
    const publication = () =>
      mcp(bearer, 'publish', { slug: 'deck', mode: 'replace', expectedRevision: 1, files })
    const before = await state()
    // The slug of a document the caller can no longer see is only said to be unavailable.
    expect(await toolResult(await publication())).toMatchObject({
      isError: true,
      value: { error: 'conflict' },
    })
    expect(await state()).toEqual(before)

    // The refusal consumed nothing: the same bytes are published once a new decision allows it.
    app.member(ada, ({ memberships }) => memberships.add('grp-team'))
    expect(await toolResult(await publication())).toMatchObject({ value: { revision: 2 } })
    expect(await lastOutcomes(3)).toEqual(['allowed', 'denied', 'allowed'])
  })
})

describe('independent document rights', () => {
  it('leave an active internal owner a Manager without any group, and internal access as it is', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const owned = await document('owned', { 'grp-team': 'manager' }, { owner: ada })
    const internal = await document('internal', { 'grp-team': 'manager' }, { internal: 'reader' })
    const clients = await connect(ada)
    app.member(ada, ({ memberships }) => memberships.clear())
    expect(await each(clients, (client) => client.manages(owned))).toEqual(all('done'))
    expect(await each(clients, (client) => client.read(internal))).toEqual(all('done'))
    expect(await each(clients, (client) => client.tag(internal, 'more'))).toEqual(all('refused'))
  })

  it.each([
    ['inactive', { status: 'inactive' }, { status: 'active' }],
    ['external', { affiliation: 'external' }, { affiliation: 'internal' }],
  ] as const)('go inactive with an %s owner and are not transferred', async (_name, lost, regained) => {
    const app = new SyntheticApplication({ [ada]: person() })
    const owned = await document('owned', {}, { owner: ada })
    const clients = await connect(ada)
    expect(await each(clients, (client) => client.manages(owned))).toEqual(all('done'))
    const owner = await ownerOf(owned)
    app.member(ada, (entry) => Object.assign(entry, lost))
    const before = await state()
    expect(await each(clients, (client) => client.manages(owned))).toEqual(all('refused'))
    expect(await each(clients, (client) => client.tag(owned, 'late'))).toEqual(all('refused'))
    expect(await state()).toEqual(before)
    expect(await ownerOf(owned)).toBe(owner)
    app.member(ada, (entry) => Object.assign(entry, regained))
    expect(await each(clients, (client) => client.manages(owned))).toEqual(all('done'))
  })
})

describe('an unavailable application', () => {
  const start = Date.now()
  const answering = (change: (answer: Exclude<Answer, 'fail'>, call: Call) => Answer) => () => {
    const usual = application.answer
    application.answer = (call) => {
      const answer = usual(call)
      return answer === 'fail' ? answer : change(answer, call)
    }
  }
  // Each stops one exchange another way. The application would allow every one of them.
  const failures: [string, () => void][] = [
    ['is unreachable', answering(() => 'fail')],
    [
      'says so',
      answering((_, { body }) => ({ status: 503, body: { ...body, error: { class: 'unavailable' } } })),
    ],
    [
      'confirms no facts',
      answering(({ body }) => ({ status: 200, body: { ...(body as object), facts: {} } })),
    ],
    [
      'answers past the deadline',
      () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
        application.during = async () => {
          clock.mockReturnValue(clock() + providerDeadlineMs + 1)
        }
      },
    ],
    [
      'never answers',
      () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        application.during = () => {
          vi.advanceTimersByTime(providerDeadlineMs)
          return new Promise(() => {})
        }
      },
    ],
  ]

  it.each(failures)('that %s refuses for now, writes nothing and is asked once', async (_name, fail) => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const clients = await connect(ada)
    expect(await each(clients, (client) => client.tag(shared, 'allowed'))).toEqual(all('done'))
    // Rights that a fallback to the local member would find.
    await localAdministrator()
    const before = await state()
    const asked = lookups().length

    fail()
    expect(await each(clients, (client) => client.tag(shared, 'fallback'))).toEqual(all('unavailable'))
    expect(await each(clients, (client) => client.read(shared))).toEqual(all('unavailable'))
    expect(lookups()).toHaveLength(asked + 6)
    expect(await lastOutcomes(6)).toEqual(Array(6).fill('unavailable'))
    expect(await state()).toEqual(before)

    // Back, the application decides afresh: a right lost meanwhile is lost, whatever Forge last heard.
    vi.restoreAllMocks()
    vi.useRealTimers()
    application.during = undefined
    application.answer = app.answer
    app.member(ada, ({ memberships }) => memberships.clear())
    expect(await each(clients, (client) => client.tag(shared, 'stale'))).toEqual(all('refused'))
    expect(await state()).toEqual(before)
    // No credential was revoked by the outage or the refusal.
    app.member(ada, ({ memberships }) => memberships.add('grp-team'))
    expect(await each(clients, (client) => client.tag(shared, 'again'))).toEqual(all('done'))
  })
})

it('an unavailable Forge learns at its next lookup what was committed without it', async () => {
  const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
  const shared = await document('shared', { 'grp-team': 'editor' })
  const clients = await connect(ada)
  const DB = new Proxy(db, {
    get: () => () => {
      throw new Error('Database unavailable')
    },
  })
  const down: Runtime = { ...runtime, env: { ...runtime.env, DB } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const asked = application.calls.length
  const attempt = (client: Client) => client.tag(shared, 'down', down).catch(() => 'down')
  expect(await each(clients, attempt)).toEqual(all('down'))
  // The fixture commits without Forge. That a real application does is its own test to pass.
  app.member(ada, ({ memberships }) => memberships.clear())
  expect(application.calls).toHaveLength(asked)
  expect(await each(clients, (client) => client.tag(shared, 'up'))).toEqual(all('refused'))
  // Each refusal is a new decision on the committed state, not a leftover of the outage.
  expect(lookups()).toHaveLength(asked + 3)
  expect((await audits()).slice(-3).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual(
    Array(3).fill(['confirmed', 'denied']),
  )
  expect(await tagsOf(shared)).toEqual([])
})

describe('an answer for another operation', () => {
  it('authorizes nothing when an earlier allowed answer comes back', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    for (const client of await connect(ada)) {
      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      const heard: Answer[] = []
      application.answer = (call) => {
        heard.push(app.answer(call))
        return heard[heard.length - 1]
      }
      expect(await client.tag(shared, 'first')).toBe('done')
      const [earlier] = heard
      app.member(ada, ({ memberships }) => memberships.clear())
      application.answer = () => earlier
      const before = await state()
      expect([client.name, await client.tag(shared, 'replayed')]).toEqual([client.name, 'unavailable'])
      application.answer = app.answer
      expect(await client.tag(shared, 'replayed')).toBe('refused')
      expect(await state()).toEqual(before)
    }
  })

  it('authorizes neither of two concurrent operations whose answers are crossed', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']), 'user-bea': person() })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const clients = await connect(ada)
    const stranger = agentClient('token', await createToken(await signIn('user-bea')))
    const before = await state()
    for (const client of clients) {
      const pair: Call[] = []
      const both = Promise.withResolvers<void>()
      application.during = (call) => {
        if (pair.push(call) === 2) both.resolve()
        return both.promise
      }
      application.answer = (call) => app.answer(pair[0] === call ? pair[1] : pair[0])
      const outcomes = await Promise.all([client.tag(shared, 'mine'), stranger.tag(shared, 'theirs')])
      expect([client.name, ...outcomes]).toEqual([client.name, 'unavailable', 'unavailable'])
    }
    application.during = undefined
    application.answer = app.answer
    expect(await state()).toEqual(before)
    expect(await stranger.tag(shared, 'theirs')).toBe('refused')
  })

  it('decides nothing when it arrives while the next operation waits for its own', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const clients = await connect(ada)
    const before = await state()
    for (const client of clients) {
      app.member(ada, ({ memberships }) => memberships.add('grp-team'))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const release = Promise.withResolvers<void>()
      const delivered = Promise.withResolvers<void>()
      let late: Call | undefined
      let allowed: Answer = 'fail'
      application.during = async (call) => {
        if (!late) {
          late = call
          allowed = app.answer(call)
          vi.advanceTimersByTime(providerDeadlineMs)
          return release.promise
        }
        release.resolve()
        await delivered.promise
        // Lets Forge read the whole late response before the next answer leaves.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      application.answer = (call) => {
        if (call !== late) return app.answer(call)
        delivered.resolve()
        return allowed
      }
      expect([client.name, await client.tag(shared, 'late')]).toEqual([client.name, 'unavailable'])
      vi.useRealTimers()
      // The late answer still allows the write; the application no longer does.
      app.member(ada, ({ memberships }) => memberships.clear())
      expect([client.name, await client.tag(shared, 'late')]).toEqual([client.name, 'refused'])
      expect(await lastOutcomes(2)).toEqual(['unavailable', 'denied'])
    }
    expect(await state()).toEqual(before)
  })
})

it('a lost acknowledgement stays unknown: a retry looks the same whoever wrote the revision', async () => {
  new SyntheticApplication({ [ada]: person(['grp-team']) })
  const bearer = await createToken(await signIn(ada))
  const write = (slug: string) =>
    mcp(bearer, 'publish', {
      slug,
      mode: 'replace',
      expectedRevision: 1,
      files: [{ path: 'index.html', content: 'second' }],
    })
  // One write commits and its response is lost; the other never reached Forge, and a colleague wrote.
  await document('mine', { 'grp-team': 'editor' })
  await write('mine')
  await document('theirs', { 'grp-team': 'editor' })
  await publish(runtime, await delegated('user-author'), {
    slug: 'theirs',
    mode: 'replace',
    expectedRevision: 1,
    files: [{ path: 'index.html', content: 'other' }],
  })
  const before = await state()
  const asked = lookups().length
  const retries = [await toolResult(await write('mine')), await toolResult(await write('theirs'))]
  expect(retries[0]).toMatchObject({ isError: true, value: { error: 'conflict' } })
  expect(retries[1]).toEqual(retries[0])
  expect(lookups()).toHaveLength(asked + 2)
  // Version 2 records a refused change, a conflict included, as denied.
  expect(await lastOutcomes(2)).toEqual(Array(2).fill(contract === '2' ? 'denied' : 'failed'))
  expect(await state()).toEqual(before)
})
