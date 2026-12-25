import { describe, expect, it } from 'vitest'
import creation from '../docs/proposals/contextual-authority-v2/fixtures/creation.json'
import { validateConfiguration } from '../src/config'
import { actorQuery, type ContextFacts, confirmContextualActor } from '../src/core/actor-confirmation'
import { projectContextualActor } from '../src/core/actor-projection'
import {
  deletedRetentionMs,
  publish,
  renameArtefact,
  restoreDeletedArtefact,
  restoreRevision,
} from '../src/core/artefacts'
import { createArtefact, type InitialAudience, prepareCreation } from '../src/core/contextual-creation'
import { prepareInContext, publishInContext } from '../src/core/contextual-publication'
import { type ContextBinding, type ContextRefusal, checkOwnedContext } from '../src/core/creation-context'
import type { BoundActor, DelegatedActor } from '../src/core/delegated-identity'
import { type ContextualOperation, runContextualOperation } from '../src/core/operation'
import { lookupAuditAction } from '../src/core/operation-audit'
import { receiveUpload } from '../src/core/upload-receive'
import { createUploads } from '../src/core/uploads'
import { db, delegated, localMember } from './actor-projection-helpers'
import { contextualDocument, type DocumentSeed } from './contextual-documents'
import {
  callerFor,
  contextual,
  decision,
  replayOf,
  type Sent,
  instance as v2Instance,
} from './contextual-operation-harness'
import { audits, racing, runtime, setupDelegatedOperations } from './delegated-operation-harness'
import { configuredEnv, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const instance = 'forge-example'
type Facts = {
  status: string
  affiliation: string
  administration: object
  groups: string[]
  contexts: ContextFacts[]
}
type Scenario = {
  id: string
  engine: {
    before: {
      artefacts: {
        id: string
        context: string
        owner: { subject: string }
        visibility: 'private'
        internal_access: DocumentSeed['internalAccess']
      }[]
    }
    operation: {
      actor: DelegatedActor
      input: {
        slug: string
        context?: string | string[]
        audience?: {
          internal_access?: InitialAudience['internalAccess']
          visibility?: 'public'
          groups?: { group: string; access: 'reader' }[]
        }
      }
    }
  }
  wire: {
    path: string
    request: { operation_id: string; actor: DelegatedActor }
    response: { status: number; body: { facts: Facts } }
  }[]
  expected: {
    outcome: string
    reason?: string
    context?: string
    after: {
      visibility: string
      internal_access: string
      owner: { subject: string }
      grants: { group: string; affiliation: string; access: string }[]
    }
    audit: { operation: string; outcome: string; context: string | null; directory: string | null }[]
  }
}
const scenarios = creation as unknown as Scenario[]
const scenario = (id: string) => scenarios.find((entry) => entry.id === id) as Scenario

const powers = {
  create: false,
  receive_internal: false,
  target_internal: false,
  open_identified: false,
  open_anonymous: false,
}
const context = (ref: string, held: Partial<ContextFacts> = {}): ContextFacts => ({
  ref,
  kind: 'unit',
  ...powers,
  ...held,
})
const A = context('ctx-unit-a', { create: true })
const B = context('ctx-unit-b', { create: true })
const north = context('ctx-agg-north', { kind: 'aggregate', create: true })

// One operation: the confirmed facts of `actor`, and the context it settled for the audit.
async function operation(actor: DelegatedActor, facts: object) {
  const bound: BoundActor = { instance, actor }
  const query = actorQuery(bound, '2')
  const body = {
    ...query,
    facts: {
      status: 'active',
      affiliation: 'internal',
      administration: { global: false, scopes: [] },
      groups: [],
      ...facts,
    },
  }
  const projected = await projectContextualActor(
    db,
    bound,
    confirmContextualActor(query, { status: 200, body }),
    '2',
  )
  if (!projected) throw new Error('Expected confirmed facts')
  const settled = new Set<string>()
  const unexpected = () => Promise.reject(new Error('Unexpected group query'))
  return {
    actor: projected,
    settled,
    bindContext: (ref: string) => void settled.add(ref),
    groups: { describe: unexpected, search: unexpected },
  }
}
const human = (...contexts: ContextFacts[]) => operation({ kind: 'human', subject: 'user-1' }, { contexts })
const page = { path: 'index.html', content: '<p>Synthetic</p>' }
type Creation = Pick<ContextualOperation, 'actor' | 'bindContext' | 'groups'>
const create = (by: Creation, slug: string, more: object = {}, target = runtime) =>
  createArtefact(target, by, { slug, files: [page], ...more })
const reason = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'allowed',
    (error: ContextRefusal) => error.reason ?? `${error.code}: ${error.message}`,
  )

const document = (slug: string) =>
  db
    .prepare(`SELECT a.id, a.visibility, a.internal_access, a.context_instance, a.context_ref, a.current_revision,
        o.delegated_kind AS owner_kind, o.delegated_subject AS owner
      FROM artefacts a JOIN members o ON o.id = a.owner_id WHERE a.slug = ?`)
    .bind(slug)
    .first<Record<string, string | number>>()
// Everything a creation may write, besides the entry of its lookup.
const tables = ['artefacts', 'revisions', 'files', 'uploads', 'artefact_grants', 'members']
const state = async () =>
  (
    await db.batch([
      ...tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
      db.prepare('SELECT * FROM audit_log WHERE action <> ? ORDER BY rowid').bind(lookupAuditAction),
    ])
  ).map(({ results }) => results)
const grantsOf = async (slug: string) =>
  (
    await db
      .prepare(`SELECT delegated_group AS "group", delegated_affiliation AS affiliation, access
        FROM artefact_grants WHERE delegated_instance = ? AND artefact_id = (
          SELECT id FROM artefacts WHERE slug = ?) ORDER BY delegated_group`)
      .bind(v2Instance, slug)
      .all()
  ).results

const bytes = new TextEncoder().encode('<p>Uploaded</p>')
async function file(path = 'index.html') {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { path, size: bytes.length, sha256 }
}
// Prepares and stores one upload, and returns it as a file to publish.
async function prepared(
  by: ContextBinding,
  slug: string,
  choice?: string,
  path = 'index.html',
  target = runtime,
) {
  const ready = await prepareCreation(target, by, { slug, context: choice, files: [await file(path)] })
  const [receipt] = ready.files
  if (!('url' in receipt)) throw new Error('Expected an upload URL')
  const token = new URL(receipt.url).pathname.split('/').at(-1) as string
  const status = await receiveUpload(target, token, String(bytes.length), new Response(bytes).body)
  expect(status).toBe(204)
  return { context: ready.context, file: { path, uploadId: receipt.uploadId } }
}
const uploads = () =>
  db
    .prepare('SELECT state, context_ref FROM uploads ORDER BY rowid')
    .all()
    .then(({ results }) => results)

const groupsPath = '/forge-authority/v2/groups'
type Run = (by: ContextualOperation, target: typeof runtime) => Promise<unknown>
// Runs one real operation against `reply` and returns its result, its calls and its audit entry.
async function operate(reply: (sent: Sent) => object, name: string, actor: DelegatedActor, run: Run) {
  const { target, sent } = contextual(reply)
  const result = await reason(
    runContextualOperation(target, name, null, callerFor(actor), (by) => run(by, target)),
  )
  return { result, sent, audit: (await audits()).at(-1)?.detail }
}

describe('the adopted creation examples, through the real operation', () => {
  async function play(task: { meta: object }, example: Scenario, run: Run) {
    const { wire, expected, engine } = example
    const replay = await replayOf(wire)
    const [entry] = expected.audit
    const { result, sent, audit } = await operate(replay.reply, entry.operation, engine.operation.actor, run)
    decision(task, example as unknown as Parameters<typeof decision>[1], { result, audit })
    await replay.conforms(sent)
    expect(audit).toMatchObject({ contract_version: '2', confirmation: 'confirmed', ...entry })
    expect(result).toBe(expected.reason ?? 'allowed')
  }

  const ids = scenarios.map(({ id }) => id).filter((id) => !['CTX-C08', 'CTX-C14'].includes(id))
  it.for(ids)('%s', async (id, { task }) => {
    const entry = scenario(id)
    const { input } = entry.engine.operation
    const { internal_access, groups, ...others } = input.audience ?? {}
    const audience = {
      ...others,
      ...(internal_access && { internalAccess: internal_access }),
      ...(groups && { groups: groups.map(({ group, access }) => ({ reference: group, access })) }),
    }
    const before = await state()
    await play(task, entry, (by, target) =>
      create(by, input.slug, { context: input.context, audience }, target),
    )
    const { outcome, context: chosen, after } = entry.expected
    if (outcome !== 'allowed') return expect(await state()).toEqual(before)
    expect(await document(input.slug)).toMatchObject({
      context_instance: v2Instance,
      context_ref: chosen,
      visibility: after.visibility,
      internal_access: after.internal_access,
      owner_kind: 'human',
      owner: after.owner.subject,
      current_revision: 1,
    })
    expect(await grantsOf(input.slug)).toEqual(after.grants)
  })

  const holding = (...contexts: ContextFacts[]) => {
    const administration = { global: false, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts }
    return ({ body }: Sent) => ({ body: { ...body, facts } })
  }

  it('CTX-C08', async ({ task }) => {
    const entry = scenario('CTX-C08')
    const { actor, input } = entry.engine.operation
    let ready: Awaited<ReturnType<typeof prepared>> | undefined
    await operate(holding(A, B), 'upload.prepare', actor, async (by, target) => {
      ready = await prepared(by, input.slug, A.ref, 'index.html', target)
    })
    if (!ready) throw new Error('Expected a prepared upload')
    const files = [ready.file]
    const before = await state()
    await play(task, entry, (by, target) => create(by, input.slug, { files }, target))
    expect(await state()).toEqual(before)
    expect(await uploads()).toEqual([{ state: 'stored', context_ref: A.ref }])
  })

  it('CTX-C14, on the existing document by ID and by slug', async ({ task }) => {
    const entry = scenario('CTX-C14')
    const { input } = entry.engine.operation
    const [stored] = entry.engine.before.artefacts
    const id = await contextualDocument({
      slug: stored.id,
      context: stored.context,
      owner: stored.owner.subject,
      visibility: stored.visibility,
      internalAccess: stored.internal_access,
    })
    const before = await state()
    await play(task, entry, ({ actor: by, bindContext }) =>
      checkOwnedContext(db, { actor: by, bindContext }, id, input.context),
    )
    // The operation it names revises the stored document; naming its slug to a creation changes nothing either.
    const revision = { slug: stored.id, files: [page], mode: 'merge' as const, context: input.context }
    await play(task, entry, (by, target) =>
      publishInContext(target, by, { ...revision, expectedRevision: 1 }),
    )
    await play(task, entry, (by, target) => create(by, stored.id, { context: input.context }, target))
    expect(await state()).toEqual(before)
  })
})

describe('initial groups', () => {
  const neutral = /^invalid_input: /
  const directory: Record<string, object> = {
    team: { active: true, eligible: true, affiliation: 'internal' },
    partners: { active: true, eligible: true, affiliation: 'external' },
    outsiders: { active: true, eligible: false, affiliation: 'external' },
    former: { active: false, eligible: false, affiliation: 'internal' },
  }
  const describeGroup = (ref: string) =>
    directory[ref]
      ? { ref, discoverable: true, label: `Label ${ref}`, kind: 'team', ...directory[ref] }
      : { ref, discoverable: false, active: true }
  // Creates `doc` in A for `named` groups; B always holds the power that A may lack.
  async function attempt(
    named: (string | { reference: string; access: string })[],
    {
      held = {},
      audience = {},
      reply,
    }: { held?: Partial<ContextFacts>; audience?: object; reply?: (sent: Sent) => object } = {},
  ) {
    const contexts = [
      { ...A, ...held },
      { ...B, open_identified: true },
    ]
    const facts = {
      status: 'active',
      affiliation: 'internal',
      administration: { global: true, scopes: [] },
      groups: ['partners', 'outsiders'],
      contexts,
    }
    const groups = named.map((entry) =>
      typeof entry === 'string' ? { reference: entry, access: 'reader' } : entry,
    )
    const before = await state()
    const done = await operate(
      (sent) =>
        sent.path !== groupsPath
          ? { body: { ...sent.body, facts } }
          : (reply?.(sent) ?? {
              body: { ...sent.body, groups: (sent.body.describe as string[]).map(describeGroup) },
            }),
      'artefact.create',
      { kind: 'human', subject: 'user-1' },
      (by, target) => create(by, 'doc', { context: A.ref, audience: { ...audience, groups } }, target),
    )
    if (done.result !== 'allowed') expect(await state()).toEqual(before)
    const asked = done.sent.filter(({ path }) => path === groupsPath)
    for (const { body } of asked) expect(body.context).toBe(A.ref)
    return { ...done, exchanges: asked.length }
  }
  const external = { open_identified: true }

  it.each([
    [['outsiders', 'team']],
    [['team', 'outsiders']],
    [['partners', 'outsiders']],
    [['outsiders', 'partners']],
    [['hidden', 'partners']],
    [['partners', 'hidden']],
    [['former', 'outsiders']],
    [['outsiders', 'former']],
  ])('%j need the power for a visible external group before any eligibility', async (named) => {
    const { result, exchanges, audit } = await attempt(named)
    expect(result).toBe('power_missing')
    expect(exchanges).toBe(1)
    expect(audit).toMatchObject({ outcome: 'denied', context: A.ref, directory: 'groups.describe' })
  })

  it('refuses a hidden, inactive or ineligible group alike, naming none', async () => {
    const results = []
    for (const [named, held] of [
      [['hidden'], {}],
      [['former'], {}],
      [['outsiders'], external],
      [['partners', 'outsiders'], external],
      [['outsiders', 'partners'], external],
    ] as const) {
      const { result, exchanges } = await attempt([...named], { held })
      expect(exchanges).toBe(1)
      results.push(result)
    }
    expect(new Set(results).size).toBe(1)
    expect(results[0]).toMatch(neutral)
    expect(results[0]).not.toMatch(/hidden|former|outsiders|partners/)
  })

  it('grants an internal group without another power, and mixed groups with it', async () => {
    expect((await attempt([{ reference: 'team', access: 'editor' }])).result).toBe('allowed')
    expect(await grantsOf('doc')).toEqual([{ group: 'team', affiliation: 'internal', access: 'editor' }])
    await db.prepare("UPDATE artefacts SET slug = 'earlier'").run()
    const named = ['partners', { reference: 'team', access: 'manager' }]
    expect((await attempt(named, { held: external })).result).toBe('allowed')
    expect(await grantsOf('doc')).toEqual([
      { group: 'partners', affiliation: 'external', access: 'reader' },
      { group: 'team', affiliation: 'internal', access: 'manager' },
    ])
    const { results } = await db
      .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.audience' ORDER BY rowid")
      .all<{ detail_json: string }>()
    expect(JSON.parse(results[1].detail_json)).toEqual({
      before: { internalAccess: 'none', groups: [], hiddenGroups: 0 },
      after: {
        internalAccess: 'none',
        groups: [
          { reference: 'partners', access: 'reader' },
          { reference: 'team', access: 'manager' },
        ],
        hiddenGroups: 0,
      },
    })
  })

  it('holds an external group to Reader', async () => {
    const editor = { reference: 'partners', access: 'editor' }
    expect((await attempt([editor], { held: external })).result).toMatch(neutral)
  })

  it('asks nothing when an earlier step refuses', async () => {
    const cases: [Parameters<typeof attempt>, string | RegExp][] = [
      [[['partners'], { held: external, audience: { visibility: 'public' } }], 'power_missing'],
      [[['team'], { audience: { internalAccess: 'reader' } }], 'power_missing'],
      [[['team'], { held: { create: false } }], 'context_not_allowed'],
      [[['team', 'team']], neutral],
      [[Array.from({ length: 51 }, (_, index) => `team-${index}`)], neutral],
    ]
    for (const [args, expected] of cases) {
      const { result, exchanges, audit } = await attempt(...args)
      expect(result).toMatch(expected)
      expect(exchanges).toBe(0)
      expect(audit).toMatchObject({ outcome: 'denied', directory: null })
    }
  })

  it('writes nothing when the description fails or names another context', async () => {
    for (const reply of [
      () => ({ status: 503, body: {} }),
      ({ body }: Sent) => ({ body: { ...body, context: B.ref, groups: [describeGroup('team')] } }),
      ({ body }: Sent) => ({ body: { ...body, groups: [] } }),
    ]) {
      const { result, audit } = await attempt(['team'], { reply })
      expect(result).toMatch(/temporarily unavailable/)
      expect(audit).toMatchObject({ outcome: 'unavailable', context: A.ref, directory: 'groups.describe' })
    }
  })
})

describe('the choice of a context', () => {
  it('chooses a sole unit beside an aggregate, and reports it', async () => {
    expect(await create(await human(A, north), 'doc')).toMatchObject({ context: A.ref, revision: 1 })
  })

  it('refuses any list, even of one context or of the prepared one', async () => {
    const by = await human(A, B)
    const ready = await prepared(by, 'doc', B.ref)
    const before = await state()
    for (const context of [[], [B.ref], [B.ref, B.ref]]) {
      for (const files of [[page], [ready.file]])
        expect(await reason(create(by, 'doc', { context, files }))).toBe('context_not_single')
      const files = [await file()]
      expect(await reason(prepareCreation(runtime, by, { slug: 'doc', context, files }))).toBe(
        'context_not_single',
      )
    }
    expect(await state()).toEqual(before)
  })

  it('takes no power from administration', async () => {
    const facts = { administration: { global: true, scopes: [] }, contexts: [context('ctx-unit-a')] }
    const admin = await operation({ kind: 'human', subject: 'user-1' }, facts)
    expect(await reason(create(admin, 'doc'))).toBe('no_creation_context')
    expect(await reason(create(admin, 'doc', { context: A.ref }))).toBe('context_not_allowed')
  })
})

describe('the initial audience', () => {
  it.each([
    [false, false, 'none'],
    [true, false, 'none'],
    [false, true, 'none'],
    [true, true, 'editor'],
  ])('with receipt %s and targeting %s defaults to %s', async (receive_internal, target_internal, access) => {
    const facts = { ...A, receive_internal, target_internal }
    expect((await create(await human(facts, B), 'doc', { context: A.ref })).audience).toEqual({
      internalAccess: access,
      visibility: 'private',
      groups: [],
    })
    expect(await document('doc')).toMatchObject({ internal_access: access, visibility: 'private' })
  })

  it('needs the power of each route it opens in this context, whatever another holds', async () => {
    const open = { target_internal: true, open_anonymous: true }
    const by = await human(A, { ...B, ...open })
    const before = await state()
    for (const audience of [{ internalAccess: 'reader' }, { visibility: 'public' }])
      expect(await reason(create(by, 'doc', { context: A.ref, audience }))).toBe('power_missing')
    expect(await state()).toEqual(before)
    await create(by, 'doc', { context: B.ref, audience: { visibility: 'public', internalAccess: 'manager' } })
    expect(await document('doc')).toMatchObject({ visibility: 'public', internal_access: 'manager' })
    const { results } = await db
      .prepare('SELECT action, detail_json FROM audit_log WHERE artefact_id IS NOT NULL ORDER BY rowid')
      .all<{ action: string; detail_json: string }>()
    expect(results.map(({ action }) => action)).toEqual([
      'artefact.visibility',
      'artefact.audience',
      'artefact.publish',
    ])
    expect(JSON.parse(results[2].detail_json)).toMatchObject({ context: B.ref })
  })

  it('may be closed explicitly', async () => {
    const by = await human({ ...A, receive_internal: true, target_internal: true })
    await create(by, 'doc', { audience: { internalAccess: 'none', visibility: 'private' } })
    expect(await document('doc')).toMatchObject({ internal_access: 'none', visibility: 'private' })
  })
})

describe('a prepared choice', () => {
  it('publishes in the context its preparation chose, even with more units since', async () => {
    const ready = await prepared(await human(A), 'doc')
    expect(ready.context).toBe(A.ref)
    const by = await human(A, B, north)
    expect(await create(by, 'doc', { files: [ready.file] })).toMatchObject({ context: A.ref })
    expect(await uploads()).toEqual([{ state: 'consumed', context_ref: A.ref }])
  })

  it.each([
    ['withdrawn', [context(A.ref), B]],
    ['detached', [B]],
  ])(
    'CTX-C08: is refused once its context is %s, never moved to the sole remaining unit',
    async (_, held) => {
      const ready = await prepared(await human(A, B), 'doc', A.ref)
      const by = await human(...held)
      const before = await state()
      for (const more of [{}, { files: [ready.file, { ...page, path: 'inline.html' }] }])
        expect(await reason(create(by, 'doc', { files: [ready.file], ...more }))).toBe('context_not_allowed')
      expect([...by.settled]).toEqual([A.ref])
      expect(await reason(create(by, 'doc', { files: [ready.file], context: B.ref }))).toBe(
        'context_not_single',
      )
      expect(await state()).toEqual(before)
      expect(await uploads()).toEqual([{ state: 'stored', context_ref: A.ref }])
    },
  )

  it('refuses uploads prepared in different contexts', async () => {
    const by = await human(A, B)
    const files = [
      (await prepared(by, 'doc', A.ref)).file,
      (await prepared(by, 'doc', B.ref, 'other.html')).file,
    ]
    const before = await state()
    expect(await reason(create(by, 'doc', { files }))).toBe('context_not_single')
    expect(await state()).toEqual(before)
  })

  it('needs a choice before issuing anything', async () => {
    const before = await state()
    const attempt = async (choice?: string, ...held: ContextFacts[]) =>
      reason(
        prepareCreation(runtime, await human(...held), {
          slug: 'doc',
          context: choice,
          files: [await file()],
        }),
      )
    expect(await attempt(undefined, A, B)).toBe('context_required')
    expect(await attempt(undefined, north)).toBe('context_required')
    expect(await attempt(undefined, context(A.ref))).toBe('no_creation_context')
    expect(await attempt('ctx-unknown', A)).toBe('context_not_allowed')
    expect(await state()).toEqual(before)
  })

  const stored = async () => (await runtime.env.BLOBS.list()).objects.map(({ key }) => key)
  it.each([
    ['expired', 'UPDATE uploads SET expires_at = 1'],
    ['from an earlier generation', 'UPDATE uploads SET member_generation = member_generation - 1'],
    ['prepared for another path', "UPDATE uploads SET path = 'other.html'"],
    ['consumed', "UPDATE uploads SET state = 'consumed'"],
  ])('stores no inline file beside an upload %s', async (_, change) => {
    const by = await human(A)
    const ready = await prepared(by, 'doc')
    await db.prepare(change).run()
    const [before, blobs] = [await state(), await stored()]
    const inline = { path: 'inline.html', content: `<p>${change}</p>` }
    expect(await reason(create(by, 'doc', { files: [ready.file, inline] }))).toMatch(/^not_found: /)
    expect(await state()).toEqual(before)
    expect(await stored()).toEqual(blobs)
  })

  // The core's bucket, running `change` before it stores its first inline file.
  const whileStoring = (change: () => Promise<unknown>) => {
    let done = false
    const BLOBS = new Proxy(runtime.env.BLOBS, {
      get(bucket, property) {
        if (property === 'put')
          return async (...args: Parameters<R2Bucket['put']>) => {
            if (!done) await change()
            done = true
            return bucket.put(...args)
          }
        const value = Reflect.get(bucket, property)
        return typeof value === 'function' ? value.bind(bucket) : value
      },
    })
    return { ...runtime, env: { ...runtime.env, BLOBS } }
  }
  // The hour of every upload ends now: after any admission already made, before whatever follows.
  const expire = async () => {
    await scheduler.wait(5)
    await db.prepare("UPDATE uploads SET expires_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)").run()
    await scheduler.wait(5)
  }
  const receipts = async () => (await db.prepare('SELECT * FROM uploads ORDER BY path').all()).results

  it('stores nothing when one upload of several is unusable, and changes none', async () => {
    const by = await human(A)
    const files = [
      (await prepared(by, 'doc')).file,
      (await prepared(by, 'doc', undefined, 'late.html')).file,
      { path: 'inline.html', content: '<p>one of several</p>' },
    ]
    await db.prepare("UPDATE uploads SET expires_at = 1 WHERE path = 'late.html'").run()
    const [before, blobs] = [await state(), await stored()]
    expect(await reason(create(by, 'doc', { files }))).toMatch(/^not_found: /)
    expect(await state()).toEqual(before)
    expect(await stored()).toEqual(blobs)
  })

  it('stores nothing when an upload expires while the groups are described', async () => {
    const actor = { kind: 'human', subject: 'user-1' } as const
    const facts = {
      status: 'active',
      affiliation: 'internal',
      administration: { global: false, scopes: [] },
      groups: [],
      contexts: [A],
    }
    const confirmed = ({ body }: Sent) => ({ body: { ...body, facts } })
    let ready: Awaited<ReturnType<typeof prepared>> | undefined
    await operate(confirmed, 'upload.prepare', actor, async (by, target) => {
      ready = await prepared(by, 'doc', A.ref, 'index.html', target)
    })
    if (!ready) throw new Error('Expected a prepared upload')
    const files = [ready.file, { path: 'inline.html', content: '<p>described too late</p>' }]
    const blobs = await stored()
    const team = { ref: 'team', discoverable: true, active: true, eligible: true, affiliation: 'internal' }
    const { result, sent } = await operate(
      async (call) => {
        if (call.path !== groupsPath) return confirmed(call)
        await expire()
        return { body: { ...call.body, groups: [{ ...team, label: 'Team', kind: 'team' }] } }
      },
      'artefact.create',
      actor,
      (by, target) =>
        create(by, 'doc', { files, audience: { groups: [{ reference: 'team', access: 'reader' }] } }, target),
    )
    expect(sent.map(({ path }) => path)).toContain(groupsPath)
    expect(result).toMatch(/^not_found: /)
    expect(await stored()).toEqual(blobs)
    expect(await document('doc')).toBeNull()
    expect(await uploads()).toEqual([{ state: 'stored', context_ref: A.ref }])
  })

  it('completes an attempt admitted before the upload expired, without extending it', async () => {
    const by = await human(A)
    const ready = await prepared(by, 'doc')
    const files = [ready.file, { path: 'inline.html', content: '<p>admitted in time</p>' }]
    let left: Record<string, unknown>[] = []
    const target = whileStoring(async () => {
      await expire()
      left = await receipts()
    })
    expect(await create(by, 'doc', { files }, target)).toMatchObject({ revision: 1 })
    expect(await receipts()).toEqual(left.map((receipt) => ({ ...receipt, state: 'consumed' })))
  })

  it.each([
    ['a purge', 'UPDATE blob_purge_epoch SET epoch = epoch + 1', /^conflict: /],
    ['the cleanup of its row', 'DELETE FROM uploads', /^not_found: /],
    ['its consumption', "UPDATE uploads SET state = 'consumed'", /^not_found: /],
    ['an earlier generation', 'UPDATE uploads SET member_generation = -1', /^not_found: /],
    ['another context', `UPDATE uploads SET context_ref = '${B.ref}'`, /^not_found: /],
  ])('refuses an admitted attempt after %s, and the next one', async (_, change, refused) => {
    const by = await human(A)
    const ready = await prepared(by, 'doc')
    const files = [ready.file, { path: 'inline.html', content: `<p>${change}</p>` }]
    let left: unknown
    let known: unknown
    const target = whileStoring(async () => {
      await expire()
      await db.prepare(change).run()
      left = await receipts()
      known = await state()
    })
    expect(await reason(create(by, 'doc', { files }, target))).toMatch(refused)
    expect(await receipts()).toEqual(left)
    expect(await state()).toEqual(known)
    const blobs = await stored()
    const again = [ready.file, { path: 'inline.html', content: `<p>again ${change}</p>` }]
    const next = await human(A, B)
    expect(await reason(create(next, 'doc', { files: again }))).toMatch(/^not_found: /)
    expect(await stored()).toEqual(blobs)
    expect(await state()).toEqual(known)
  })

  it('leaves its upload as it was when the slug is lost during storage', async () => {
    const by = await human(A)
    const ready = await prepared(by, 'doc')
    const files = [ready.file, { path: 'inline.html', content: '<p>slug lost</p>' }]
    const before = await receipts()
    const other = await operation({ kind: 'human', subject: 'user-2' }, { contexts: [A] })
    const target = whileStoring(() => create(other, 'doc'))
    expect(await reason(create(by, 'doc', { files }, target))).toBe('conflict: The slug is unavailable')
    expect(await receipts()).toEqual(before)
    const { results } = await db.prepare('SELECT created_by FROM artefacts').all()
    expect(results).toHaveLength(1)
  })

  it('judges the hour at the commit when nothing is stored first', async () => {
    const by = await human(A)
    const ready = await prepared(by, 'doc')
    const before = await state()
    const target = racing(expire)
    // Reading the context of the upload says nothing of its hour.
    expect(await reason(create(by, 'doc', { files: [ready.file] }, target))).toMatch(/^not_found: /)
    expect(await document('doc')).toBeNull()
    expect((await state())[0]).toEqual(before[0])
  })

  describe.each(['version 1', 'standalone', 'version 2'])('a %s revision', (mode) => {
    // A document at revision 1, one stored upload for it, and `publish` as its owner.
    async function publishing() {
      const by = mode === 'version 2' ? await human(A) : null
      const standalone = mode === 'standalone'
      const configuration = validateConfiguration(configuredEnv())
      if (!('config' in configuration)) throw new Error(configuration.errors.join('; '))
      const core = standalone ? { ...runtime, config: configuration.config } : runtime
      const actor =
        by?.actor ??
        (standalone ? { ...(await localMember('local')), generation: 1 } : await delegated('user-1'))
      const send = (files: Parameters<typeof publish>[2]['files'], env = core.env, more: object = {}) =>
        publish({ ...core, env }, actor, { slug: 'doc', files, mode: 'merge', ...more })
      if (by) await create(by, 'doc')
      else await send([page])
      const input = { slug: 'doc', files: [await file('uploaded.html')] }
      const issued = by
        ? await prepareInContext(core, by as unknown as ContextualOperation, input)
        : await createUploads(core, actor, input)
      const [receipt] = issued.files
      if (!('url' in receipt)) throw new Error('Expected a pending upload')
      const token = new URL(receipt.url).pathname.split('/').at(-1) as string
      expect(await receiveUpload(core, token, String(bytes.length), new Response(bytes).body)).toBe(204)
      return { send, upload: { path: 'uploaded.html', uploadId: receipt.uploadId } }
    }
    const inline = (content: string) => ({ path: 'inline.html', content: `<p>${mode}: ${content}</p>` })
    const paths = async () =>
      (
        await db
          .prepare(`SELECT path FROM files JOIN artefacts ON id = artefact_id AND current_revision = revision
            WHERE slug = 'doc' ORDER BY path`)
          .all<{ path: string }>()
      ).results.map(({ path }) => path)

    it.each([
      ['expired', 'UPDATE uploads SET expires_at = 1'],
      ['from an earlier generation', 'UPDATE uploads SET member_generation = member_generation - 1'],
      ['prepared for another path', "UPDATE uploads SET path = 'other.html'"],
      ['consumed', "UPDATE uploads SET state = 'consumed'"],
    ])('stores no inline file beside an upload %s', async (_, change) => {
      const { send, upload } = await publishing()
      await db.prepare(change).run()
      const [before, blobs] = [await state(), await stored()]
      expect(await reason(send([inline(change), upload]))).toMatch(/^not_found: /)
      expect(await state()).toEqual(before)
      expect(await stored()).toEqual(blobs)
    })

    it('completes an attempt admitted before the upload expired, without extending it', async () => {
      const { send, upload } = await publishing()
      let left: Record<string, unknown>[] = []
      const { env } = whileStoring(async () => {
        await expire()
        left = await receipts()
      })
      expect(await send([upload, inline('in time')], env)).toMatchObject({ revision: 2 })
      expect(await paths()).toEqual(['index.html', 'inline.html', 'uploaded.html'])
      expect(await receipts()).toEqual(left.map((receipt) => ({ ...receipt, state: 'consumed' })))
    })

    it('keeps that attempt when it retries over a competing revision, unless one was expected', async () => {
      const { send, upload } = await publishing()
      const compete = (content: string) =>
        whileStoring(async () => {
          await expire()
          await send([{ path: 'competing.html', content }])
        }).env
      const conflict = send([upload, inline('expected')], compete('first'), { expectedRevision: 1 })
      expect(await reason(conflict)).toMatch(/^conflict: /)
      expect(await paths()).toEqual(['competing.html', 'index.html'])
      expect(await receipts()).toMatchObject([{ state: 'stored' }])

      await db.prepare("UPDATE uploads SET expires_at = unixepoch('subsec') * 1000 + 60000").run()
      expect(await send([upload, inline('retried')], compete('second'))).toMatchObject({ revision: 4 })
      expect(await paths()).toEqual(['competing.html', 'index.html', 'inline.html', 'uploaded.html'])
    })

    it.each([
      ['a purge', 'UPDATE blob_purge_epoch SET epoch = epoch + 1', /^conflict: /],
      ['the cleanup of its row', 'DELETE FROM uploads', /^not_found: /],
      ['its consumption', "UPDATE uploads SET state = 'consumed'", /^not_found: /],
      ['an earlier generation', 'UPDATE uploads SET member_generation = -1', /^not_found: /],
    ])('refuses an admitted attempt after %s, and the next one', async (_, change, refused) => {
      const { send, upload } = await publishing()
      let known: unknown
      const { env } = whileStoring(async () => {
        await expire()
        await db.prepare(change).run()
        known = await state()
      })
      expect(await reason(send([upload, inline(change)], env))).toMatch(refused)
      expect(await state()).toEqual(known)
      const blobs = await stored()
      expect(await reason(send([upload, inline(`again ${change}`)]))).toMatch(/^not_found: /)
      expect(await stored()).toEqual(blobs)
      expect(await state()).toEqual(known)
    })

    it('judges the hour at the commit when nothing is stored first', async () => {
      const { send, upload } = await publishing()
      expect(await reason(send([upload], racing(expire).env))).toMatch(/^not_found: /)
      expect(await paths()).toEqual(['index.html'])
    })
  })

  it('answers the inline limit alike whether or not another context holds the bytes', async () => {
    const target = { ...runtime, config: { ...runtime.config, maxBlobWritesPerCall: 1 } }
    const files = ['one', 'two'].map((name) => ({ path: `${name}.html`, content: `<p>limit ${name}</p>` }))
    const attempt = async () => reason(create(await human(B), 'doc', { files }, target))
    const unheld = await attempt()
    expect(unheld).toMatch(/^too_large: /)
    const other = await operation({ kind: 'human', subject: 'user-2' }, { contexts: [A] })
    await create(other, 'private', { files: [files[0]] })
    expect(await attempt()).toBe(unheld)
    expect(await document('doc')).toBeNull()
  })

  it('finds neither another person’s upload nor one prepared without a context', async () => {
    const { file: theirs } = await prepared(await human(A), 'doc')
    const other = await operation({ kind: 'human', subject: 'user-2' }, { contexts: [A] })
    const missing = 'not_found: Stored upload not found for this file'
    expect(await reason(create(other, 'doc', { files: [theirs] }))).toBe(missing)
    await db.prepare('UPDATE uploads SET context_ref = NULL').run()
    expect(await reason(create(await human(A), 'doc', { files: [theirs] }))).toBe(missing)
    expect(await document('doc')).toBeNull()
    expect(await uploads()).toEqual([{ state: 'stored', context_ref: null }])
  })

  it('is not usable by a version 1 publication', async () => {
    const { file: ready } = await prepared(await human(A), 'doc')
    const actor = await delegated('user-1')
    expect(await reason(publish(runtime, actor, { slug: 'doc', files: [ready], mode: 'merge' }))).toMatch(
      /^not_found/,
    )
    expect(await uploads()).toEqual([{ state: 'stored', context_ref: A.ref }])
  })
})

describe('a slug that is taken', () => {
  const taken = 'conflict: The slug is unavailable'

  it('never adds to or rebinds the document that holds it, whoever owns it', async () => {
    const by = await human(A, B)
    await create(by, 'doc', { context: A.ref })
    const before = await state()
    const other = { kind: 'human', subject: 'user-2' } as const
    const powerless = await operation(other, { contexts: [context(A.ref), context(B.ref)] })
    for (const [slug, refused] of [
      ['doc', 'context_not_allowed'],
      ['free', 'context_not_allowed'],
    ])
      expect(await reason(create(powerless, slug, { context: B.ref }))).toBe(refused)
    // Only the owner attached to the stored context learns that it differs.
    const detached = await human(B)
    for (const stranger of [await operation(other, { contexts: [A, B] }), detached])
      for (const choice of [A.ref, B.ref].filter((ref) => stranger !== detached || ref === B.ref)) {
        expect(await reason(create(stranger, 'doc', { context: choice }))).toBe(taken)
        const request = { slug: 'doc', context: choice, files: [await file()] }
        expect(await reason(prepareCreation(runtime, stranger, request))).toBe(taken)
      }
    expect(await reason(create(await human(A, B), 'doc', { context: A.ref }))).toBe(taken)
    expect(await state()).toEqual(before)
  })

  it('CTX-C14: refuses its owner another context, in the context it keeps', async () => {
    const { engine, wire, expected } = scenario('CTX-C14')
    const { actor, input } = engine.operation
    const author = await operation(actor, { contexts: [{ ...A, target_internal: true }] })
    await create(author, 'doc', { audience: { internalAccess: 'reader' } })
    const before = await state()
    const { facts } = wire[0].response.body
    const attempts = [
      (by: Creation) => create(by, 'doc', { context: input.context }),
      async (by: Creation) =>
        prepareCreation(runtime, by, { slug: 'doc', context: input.context, files: [await file()] }),
    ]
    for (const attempt of attempts) {
      const by = await operation(actor, facts)
      expect(await reason(attempt(by))).toBe(expected.reason)
      expect([...by.settled]).toEqual([expected.audit[0].context])
    }
    expect(await state()).toEqual(before)
  })

  it.each(['publication', 'preparation'])('during the %s leaves the winner alone', async (step) => {
    const ready = await prepared(await human(A), 'doc')
    const by = await human(B)
    let before: unknown
    const target = racing(async () => {
      await create(by, 'doc')
      before = await state()
    })
    const loser = await human(A)
    const attempt =
      step === 'publication'
        ? create(loser, 'doc', { files: [ready.file] }, target)
        : prepareCreation(target, loser, { slug: 'doc', files: [await file()] })
    expect(await reason(attempt)).toBe(taken)
    expect(await state()).toEqual(before)
    expect(await document('doc')).toMatchObject({ context_ref: B.ref, current_revision: 1 })
  })

  it('stays taken while its document is in the trash', async () => {
    await create(await human(A), 'doc')
    await db.prepare('UPDATE artefacts SET deleted_at = 1').run()
    expect(await reason(create(await human(A), 'doc'))).toBe(taken)
  })
})

describe('the stored context', () => {
  it('outlives revisions, restoration, rename, trash and a change of owner', async () => {
    await create(await human(A), 'doc')
    const { id } = (await document('doc')) as { id: string }
    const actor = await delegated('user-1')
    const kept = async () =>
      expect(
        await db.prepare('SELECT context_instance, context_ref FROM artefacts WHERE id = ?').bind(id).first(),
      ).toEqual({ context_instance: instance, context_ref: A.ref })
    const edit = { slug: 'doc', files: [{ ...page, content: 'Edited' }], mode: 'replace' as const }
    await publish(runtime, actor, edit)
    await kept()
    await restoreRevision(runtime, actor, 'doc', 1)
    await kept()
    await renameArtefact(runtime, actor, 'doc', 'renamed')
    await kept()
    const at = Date.now() - deletedRetentionMs / 2
    await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(at, id).run()
    const admin = await delegated('user-9', { administration: { global: true, scopes: [] } })
    await restoreDeletedArtefact(runtime, admin, 'renamed')
    await kept()
    await db.prepare('UPDATE artefacts SET owner_id = ? WHERE id = ?').bind(admin.id, id).run()
    await kept()
  })

  it('CTX-C14: is checked on an existing document, whatever the power to create', async () => {
    await create(await human(A), 'doc')
    const { id } = (await document('doc')) as { id: string }
    const before = await state()
    const check = async (by: ContextBinding, named?: string | string[]) =>
      checkOwnedContext(db, by, id, named).catch((error: ContextRefusal) => error.reason)
    for (const held of [[A, B], [context(A.ref), B], [context(A.ref)]]) {
      const by = await human(...held)
      expect(await check(by, B.ref)).toBe('context_change_refused')
      expect(await check(by, [A.ref, B.ref])).toBe('context_not_single')
      for (const named of [undefined, A.ref]) expect(await check(by, named)).toBe(true)
      expect([...by.settled]).toEqual([A.ref])
    }
    // Anyone else learns nothing: a stranger, a global administrator or the owner once detached.
    const administration = { global: true, scopes: [] }
    for (const by of [
      await operation({ kind: 'human', subject: 'user-2' }, { contexts: [A, B] }),
      await operation({ kind: 'human', subject: 'user-2' }, { administration, contexts: [A, B] }),
      await human(B),
    ]) {
      expect(await check(by, B.ref)).toBe(false)
      expect([...by.settled]).toEqual([])
    }
    expect(await state()).toEqual(before)
  })

  it('is never replaced, removed or given afterwards', async () => {
    await create(await human(A), 'doc')
    await publish(runtime, await delegated('user-1'), { slug: 'unbound', files: [page], mode: 'merge' })
    expect(await document('unbound')).toMatchObject({ context_ref: null, internal_access: 'editor' })
    for (const [slug, at, ref] of [
      ['doc', instance, B.ref],
      ['doc', 'forge-other', A.ref],
      ['doc', null, null],
      ['unbound', instance, A.ref],
    ])
      await expect(
        db
          .prepare('UPDATE artefacts SET context_instance = ?2, context_ref = ?3 WHERE slug = ?1')
          .bind(slug, at, ref)
          .run(),
      ).rejects.toThrow('Artefact context is immutable')
  })
})
