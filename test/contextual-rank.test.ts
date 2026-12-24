import { describe, expect, it } from 'vitest'
import access from '../docs/proposals/contextual-authority-v2/fixtures/access-and-ownership.json'
import type { ContextualProjection } from '../src/core/actor-projection'
import { accessLevel } from '../src/core/artefact-access'
import { head, noDocument } from '../src/core/artefact-head'
import { getArtefactDetails } from '../src/core/artefact-queries'
import { artefactView } from '../src/core/artefact-view'
import {
  deleteArtefact,
  editFile,
  editNotes,
  getArtefact,
  listArtefacts,
  publish,
  renameArtefact,
  restoreDeletedArtefact,
  setVisibility,
} from '../src/core/artefacts'
import { attributionReference } from '../src/core/attribution'
import { type CatalogueAccess, catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { catalogueFacets, selectableGroup } from '../src/core/catalogue-facets'
import { addComment, deleteComment, setCommentStatus } from '../src/core/comment-writes'
import { listComments } from '../src/core/comments'
import { prepareInContext, publishInContext } from '../src/core/contextual-publication'
import { setDelegatedAudience } from '../src/core/delegated-audience'
import { transferToRecipient } from '../src/core/delegated-transfer'
import { hasReadableFavourites, setFavourite } from '../src/core/favourites'
import { runContextualOperation } from '../src/core/operation'
import { commitRevision } from '../src/core/revision-commit'
import { getNotes } from '../src/core/revision-notes'
import { createShareLink } from '../src/core/share-management'
import { createUploads } from '../src/core/uploads'
import { db, rank } from './actor-projection-helpers'
import { attached, contextualActor, contextualDocument, type DocumentSeed } from './contextual-documents'
import {
  audited,
  callerFor,
  contextual,
  decision,
  type Facts,
  instance,
  type Sent,
  scenario,
} from './contextual-operation-harness'
import { audits, runtime, setupDelegatedOperations } from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const page = { path: 'index.html', content: '<p>Synthetic</p>' }
const code = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'allowed',
    (error: { code?: string }) => error.code ?? String(error),
  )
// Every table a refused operation could have changed.
const tables = ['artefacts', 'revisions', 'files', 'artefact_grants', 'share_links', 'comments', 'members']
const state = async () =>
  (
    await db.batch([
      ...tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
      db.prepare('SELECT * FROM uploads ORDER BY rowid'),
      db.prepare('SELECT * FROM audit_log ORDER BY rowid'),
    ])
  ).map(({ results }) => results)

// The rank of one document as each reader of the policy decides it. They must agree.
async function decided(actor: ContextualProjection, slug: string) {
  const row = await head(db, slug, actor)
  const listed = (await listArtefacts(runtime, actor, {})).artefacts.find((entry) => entry.slug === slug)
  const catalogue = await searchArtefacts(runtime, actor, new URLSearchParams())
  const counts = await catalogueCounts(runtime, actor)
  const total = (await listArtefacts(runtime, actor, {})).artefacts.length
  const detail = await getArtefactDetails(runtime, actor, slug).catch(() => null)
  expect(await rank(actor, row?.id as string)).toBe(row?.rank)
  expect(listed?.access ?? null).toBe(accessLevel(row?.rank ?? 0))
  expect(catalogue.artefacts.some((entry) => entry.slug === slug)).toBe(listed !== undefined)
  expect(counts?.all).toBe(total)
  expect(detail?.access ?? null).toBe(accessLevel(row?.rank ?? 0))
  return { access: accessLevel(row?.rank ?? 0), canTransfer: detail?.canTransfer ?? false }
}

type Example = {
  id: string
  engine: {
    before: {
      artefacts: {
        id: string
        context: string | null
        owner: { subject: string }
        visibility: 'private' | 'public'
        internal_access: DocumentSeed['internalAccess']
        grants: { group: string; affiliation: 'internal' | 'external'; access: 'reader' }[]
      }[]
    }
    operation: { name: string; actor: { kind: 'human'; subject: string } }
  }
  wire: { response: { body?: { facts?: Facts } } }[]
  expected: { outcome: string; rank?: string }
}

describe('the adopted rank examples', () => {
  const reads = (access as unknown as Example[]).filter(
    ({ engine }) => engine.operation.name === 'artefact.read',
  )
  it.each(reads.map((entry) => [entry.id, entry] as const))('%s', async (_, { engine, wire, expected }) => {
    const [seed] = engine.before.artefacts
    await contextualDocument({
      slug: seed.id,
      context: seed.context,
      owner: seed.owner.subject,
      visibility: seed.visibility,
      internalAccess: seed.internal_access,
      grants: seed.grants.map(({ group, ...grant }) => ({ reference: group, ...grant })),
    })
    const actor = await contextualActor(engine.operation.actor, wire[0].response.body?.facts)
    // A document without files has no detail page; its rank is still the head's.
    if (seed.context === null)
      return expect(accessLevel((await head(db, seed.id, actor))?.rank ?? 0)).toBe(expected.rank ?? null)
    expect((await decided(actor, seed.id)).access).toBe(expected.rank ?? null)
  })

  it('CTX-R07, by the external person themselves', async ({ task }) => {
    const example = scenario('CTX-R07')
    const { engine } = example as unknown as Example
    const { actor } = engine.operation
    const [seed] = engine.before.artefacts
    await contextualDocument({
      slug: seed.id,
      context: seed.context,
      owner: seed.owner.subject,
      visibility: seed.visibility,
      internalAccess: seed.internal_access,
      grants: seed.grants.map(({ group, ...grant }) => ({ reference: group, ...grant })),
    })
    const [{ request, response }] = example.wire
    const own = (value: unknown, { body }: Sent) =>
      JSON.parse(JSON.stringify(value).replaceAll(request.operation_id, body.operation_id))
    const { target, sent } = contextual((call) => ({ body: own(response.body, call) }))
    const documents = () => db.prepare('SELECT * FROM artefacts, revisions').all()
    const before = (await documents()).results
    const publication = { slug: seed.id, files: [page], mode: 'merge' as const, expectedRevision: 1 }
    const attempt = runContextualOperation(target, 'artefact.publish', null, callerFor(actor), (by) =>
      publishInContext(target, by, publication),
    )
    const refusal = await attempt.catch(({ code, message }) => ({ code, message }))
    decision(task, example, { result: refusal, audit: (await audits()).at(-1)?.detail })
    expect(refusal).toEqual({ code: 'forbidden', message: 'editor access is required' })
    expect(sent.map(({ body }) => body)).toEqual([own(request, sent[0])])
    expect((await documents()).results).toEqual(before)
    expect((await audits()).map(({ detail }) => detail)).toEqual([
      expect.objectContaining({ ...example.expected.audit[0], ...audited(actor) }),
    ])
  })
})

describe('roles held in two contexts', () => {
  it('reads each document with the facts of its own context only', async () => {
    const seeds = [
      { slug: 'a-open', context: a, internalAccess: 'manager' },
      { slug: 'b-open', context: b, internalAccess: 'reader' },
      { slug: 'b-private', context: b },
      { slug: 'b-public', context: b, visibility: 'public', internalAccess: 'manager' },
    ] as const
    for (const seed of seeds) await contextualDocument({ owner: 'someone', ...seed })
    await contextualDocument({
      slug: 'a-foreign',
      context: a,
      owner: 'someone',
      internalAccess: 'manager',
      at: 'forge-other',
    })
    const seen = async (facts: Partial<Facts>, who = 'user-1') => {
      const actor = await contextualActor(who, facts)
      const ranks: Record<string, string | null> = {}
      for (const { slug } of [...seeds, { slug: 'a-foreign' }])
        ranks[slug] = (await decided(actor, slug)).access
      return ranks
    }
    const none = {
      'a-open': null,
      'b-open': null,
      'b-private': null,
      'b-public': 'reader',
      'a-foreign': null,
    }
    const receives = { receive_internal: true }
    const everythingElse = {
      create: true,
      target_internal: true,
      open_identified: true,
      open_anonymous: true,
    }
    expect(await seen({ contexts: [attached(a, receives), attached(b, everythingElse)] })).toEqual({
      ...none,
      'a-open': 'manager',
    })
    expect(await seen({ contexts: [attached(a, everythingElse), attached(b, receives)] })).toEqual({
      ...none,
      'b-open': 'reader',
      'b-public': 'manager',
    })
    // A recipient in both keeps each document's own level: Manager in A lends nothing in B.
    expect(await seen({ contexts: [attached(a, receives), attached(b, receives)] })).toEqual({
      ...none,
      'a-open': 'manager',
      'b-open': 'reader',
      'b-public': 'manager',
    })
    // A scope is never a right, not even one named like the context; nor is an equal group reference.
    const scoped = { administration: { global: false, scopes: [a, b] }, groups: [a, b] }
    expect(await seen(scoped)).toEqual(none)
    expect(await seen({ administration: { global: true, scopes: [] } })).toEqual({
      'a-open': 'manager',
      'b-open': 'manager',
      'b-private': 'manager',
      'b-public': 'manager',
      'a-foreign': 'manager',
    })
  })

  it('keeps explicit group grants independent of every context power', async () => {
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'editor' } as const
    const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
    await contextualDocument({ slug: 'shared', context: a, owner: 'someone', grants: [team, partners] })
    const access = async (facts: Partial<Facts>) =>
      (await decided(await contextualActor('user-1', facts), 'shared')).access
    expect(await access({ groups: ['grp-team'] })).toBe('editor')
    expect(await access({ groups: ['grp-team'], contexts: [attached(b, { create: true })] })).toBe('editor')
    expect(await access({ affiliation: 'external', groups: ['grp-partners'] })).toBe('reader')
    expect(await access({ affiliation: 'external', groups: ['grp-team'] })).toBeNull()
    expect(await access({ contexts: [attached(a, { create: true, target_internal: true })] })).toBeNull()
  })

  it('filters within the readable documents and restarts a cursor when a context changes', async () => {
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
    for (let index = 0; index < 52; index++)
      await contextualDocument({ slug: `a-${index}`, context: a, owner: 'someone', internalAccess: 'reader' })
    await contextualDocument({
      slug: 'b-team',
      context: b,
      owner: 'someone',
      internalAccess: 'reader',
      grants: [team],
    })
    const inA = await contextualActor('user-1', { contexts: [attached(a, { receive_internal: true })] })
    const inB = await contextualActor('user-1', { contexts: [attached(b, { receive_internal: true })] })
    const search = async (
      actor: ContextualProjection,
      query = '',
      preset?: CatalogueAccess,
      cursor?: string,
    ) => {
      const found = await searchArtefacts(runtime, actor, new URLSearchParams(query), preset, cursor)
      return { ...found, slugs: found.artefacts.map(({ slug }) => slug) }
    }
    // The filter names a grant the reader does not hold: it narrows and never opens.
    expect((await search(inA, 'group=grp-team')).slugs).toEqual([])
    expect((await search(inB, 'group=grp-team')).slugs).toEqual(['b-team'])
    expect(await catalogueCounts(runtime, inA)).toMatchObject({ all: 52, internal: 52, groups: 0 })
    expect(await catalogueCounts(runtime, inB)).toMatchObject({ all: 1, internal: 0, groups: 1 })
    const first = await search(inA)
    expect(first.nextCursor).toBeDefined()
    expect((await search(inA, '', undefined, first.nextCursor)).slugs).toHaveLength(2)
    expect(await search(inB, '', undefined, first.nextCursor)).toMatchObject({ changed: true, slugs: [] })
    const listed = await listArtefacts(runtime, inA, {})
    const moved = listArtefacts(runtime, inB, { cursor: listed.nextCursor })
    expect(await code(moved)).toBe('invalid_input')
    // Losing or gaining a power that lists no document leaves the page where it was.
    const creating = await contextualActor('user-1', {
      contexts: [attached(a, { receive_internal: true, create: true })],
    })
    expect((await search(creating, '', undefined, first.nextCursor)).slugs).toHaveLength(2)
  })
})

describe('effective ownership', () => {
  const team = { reference: 'grp-managers', affiliation: 'internal', access: 'manager' } as const
  const owning = { contexts: [attached(a)] }
  const elsewhere = {
    contexts: [attached(b, { create: true, receive_internal: true, target_internal: true })],
  }
  const agent = {
    kind: 'agent',
    subject: 'agent-1',
    represents: { kind: 'human', subject: 'owner' },
  } as const

  it('follows the attachment to the document context, for the person and their agents', async () => {
    await contextualDocument({ slug: 'owned', context: a, owner: 'owner' })
    const power = async (facts: Partial<Facts>, who: Parameters<typeof contextualActor>[0] = 'owner') =>
      decided(await contextualActor(who, facts), 'owned')
    const manager = { access: 'manager', canTransfer: true }
    const nothing = { access: null, canTransfer: false }
    // No power is needed, creation included.
    expect(await power(owning)).toEqual(manager)
    expect(await power(owning, agent)).toEqual(manager)
    expect(await power(elsewhere)).toEqual(nothing)
    expect(await power(elsewhere, agent)).toEqual(nothing)
    expect(await power({ ...elsewhere, administration: { global: false, scopes: [a] } })).toEqual(nothing)
    expect(await power(owning, 'someone')).toEqual(nothing)
    expect(await power({ affiliation: 'external', contexts: [attached(a)] })).toEqual(nothing)
    expect(await power({ administration: { global: true, scopes: [] } }, 'admin')).toEqual(manager)
    expect(await power(owning)).toEqual(manager)
  })

  it('leaves a detached owner their other grants, without the gestures reserved to the owner', async () => {
    const id = await contextualDocument({ slug: 'owned', context: a, owner: 'owner', grants: [team] })
    const before = await state()
    const detached = await contextualActor('owner', { ...elsewhere, groups: ['grp-managers'] })
    expect(await decided(detached, 'owned')).toEqual({ access: 'manager', canTransfer: false })
    const context = { actor: detached, groups: null }
    const change = { newOwner: 'self' as const, expectedOwnerId: detached.id, artefactId: id }
    expect(await code(transferToRecipient(runtime, context, 'owned', change))).toBe('forbidden')
    expect(await state()).toEqual(before)
    // Manager through the group still applies to ordinary writes.
    expect(await code(renameArtefact(runtime, detached, 'owned', 'moved', id))).toBe('allowed')
  })

  it('returns with the attachment, unless ownership was transferred meanwhile', async () => {
    const id = await contextualDocument({ slug: 'owned', context: a, owner: 'owner' })
    const manage = async () => (await decided(await contextualActor('owner', owning), 'owned')).access
    const lost = await contextualActor('owner', elsewhere)
    expect((await decided(lost, 'owned')).access).toBeNull()
    expect(await manage()).toBe('manager')
    const next = await attributionReference(db, instance, { kind: 'human', subject: 'successor' })
    await db.batch([
      next.ensure,
      db.prepare('UPDATE artefacts SET owner_id = ? WHERE id = ?').bind(next.memberId, id),
    ])
    expect(await manage()).toBeNull()
    expect((await decided(await contextualActor('successor', owning), 'owned')).canTransfer).toBe(true)
  })

  it('is not effective on a document without a context', async () => {
    const grants = [{ ...team, access: 'reader' as const }]
    await contextualDocument({
      slug: 'legacy',
      context: null,
      owner: 'owner',
      internalAccess: 'manager',
      grants,
    })
    const contexts = [attached(a, { receive_internal: true }), attached(b, { receive_internal: true })]
    const at = async (facts: Partial<Facts>) =>
      (await head(db, 'legacy', await contextualActor('owner', { contexts, ...facts })))?.rank
    expect(await at({})).toBe(0)
    expect(await at({ groups: ['grp-managers'] })).toBe(1)
    expect(await at({ administration: { global: true, scopes: [] } })).toBe(3)
  })

  it('decides the answer about a deleted document', async () => {
    const id = await contextualDocument({ slug: 'owned', context: a, owner: 'owner' })
    const owner = await contextualActor('owner', owning)
    await deleteArtefact(runtime, owner, 'owned', id)
    const answer = async (facts: Partial<Facts>) =>
      publish(runtime, await contextualActor('owner', facts), {
        slug: 'owned',
        files: [page],
        mode: 'replace',
      }).catch(({ message }) => message)
    expect(await answer(owning)).toBe('This slug belongs to a deleted artefact')
    expect(await answer(elsewhere)).toBe('The slug is unavailable')
  })
})

describe('guarded writes', () => {
  const owning = { contexts: [attached(a, { create: true })] }
  const detached = {
    contexts: [attached(b, { create: true, receive_internal: true, target_internal: true })],
  }

  // Each write by the recorded owner of a document in A, with the facts given.
  const writes = (id: string, commentId: string) => {
    const file = { slug: 'owned', path: 'index.html', oldText: 'a', newText: 'b', expectedRevision: 1 }
    const upload = { slug: 'owned', files: [{ path: 'x.txt', size: 1, sha256: '1'.repeat(64) }] }
    const revision = { slug: 'owned', files: [page], mode: 'merge' as const }
    const direct = { id, slug: 'owned', current: 1, action: 'artefact.notes' as const, notes: null }
    return {
      publish: (by) => publish(runtime, by, revision),
      edit: (by) => editFile(runtime, by, file),
      notes: (by) => editNotes(runtime, by, { slug: 'owned', notes: null, expectedRevision: 1 }),
      batch: (by) => commitRevision(runtime, by, direct),
      uploads: (by) => createUploads(runtime, by, upload),
      rename: (by) => renameArtefact(runtime, by, 'owned', 'renamed', id),
      remove: (by) => deleteArtefact(runtime, by, 'owned', id),
      audience: (by) => setDelegatedAudience(runtime, by, null, 'owned', { internalAccess: 'none' }),
      visibility: (by) => setVisibility(runtime, by, 'owned', 'private'),
      link: (by) => createShareLink(runtime, by, { slug: 'owned' }),
      comment: (by) => addComment(db, by, { slug: 'owned', body: 'Synthetic' }),
      status: (by) => setCommentStatus(db, by, { slug: 'owned', id: commentId, status: 'resolved' }),
      moderate: (by) => deleteComment(db, by, { slug: 'owned', id: commentId }),
      favourite: (by) => setFavourite(runtime, by, id, true),
    } satisfies Record<string, (by: ContextualProjection) => Promise<unknown>>
  }

  it('refuse a detached owner everything, change nothing and tell nothing apart', async () => {
    const id = await contextualDocument({ slug: 'owned', context: a, owner: 'owner' })
    const owner = await contextualActor('owner', owning)
    const { id: commentId } = await addComment(db, owner, { slug: 'owned', body: 'Mine' })
    const by = await contextualActor('owner', detached)
    const before = await state()
    for (const [name, write] of Object.entries(writes(id, commentId))) {
      expect(await code(write(by)), name).not.toBe('allowed')
      expect(await state(), name).toEqual(before)
    }
    for (const read of [
      () => getArtefact(runtime, { actor: by, groups: null }, 'owned'),
      () => getNotes(runtime, by, 'owned'),
      () => listComments(db, by, { slug: 'owned' }),
    ])
      expect(await code(read())).toBe('not_found')
  })

  it('serve the effective owner, and revise without touching the context', async () => {
    const id = await contextualDocument({
      slug: 'owned',
      context: a,
      owner: 'owner',
      internalAccess: 'reader',
    })
    const owner = await contextualActor('owner', { contexts: [attached(a)] })
    const revision = { slug: 'owned', files: [page], mode: 'merge' as const }
    expect(await publish(runtime, owner, revision, undefined, id)).toMatchObject({ revision: 2 })
    expect(await getNotes(runtime, owner, 'owned')).toMatchObject({ revision: 2 })
    expect(await code(setFavourite(runtime, owner, id, true))).toBe('allowed')
    expect(await hasReadableFavourites(runtime, owner)).toBe(true)
    expect(await hasReadableFavourites(runtime, await contextualActor('owner', detached))).toBe(false)
    const stored = await db
      .prepare('SELECT context_instance, context_ref, owner_id, internal_access FROM artefacts WHERE id = ?')
      .bind(id)
      .first()
    expect(stored).toEqual({
      context_instance: instance,
      context_ref: a,
      owner_id: owner.id,
      internal_access: 'reader',
    })
  })

  it('open no route on the powers of another context, whoever asks, and still reduce', async () => {
    const id = await contextualDocument({
      slug: 'owned',
      context: a,
      owner: 'owner',
      internalAccess: 'reader',
    })
    const every = { create: true, target_internal: true, open_identified: true, open_anonymous: true }
    const contexts = [attached(a), attached(b, every)]
    const facts = { contexts, administration: { global: true, scopes: [] } }
    const by = await contextualActor('owner', facts)
    const raised = { internalAccess: 'editor' as const }
    const revision = { slug: 'owned', files: [page], mode: 'merge' as const }
    const before = await state()
    for (const opening of [
      () => setVisibility(runtime, by, 'owned', 'public'),
      () => setDelegatedAudience(runtime, by, null, 'owned', raised),
      () => setDelegatedAudience(runtime, by, null, 'owned', { visibility: 'public' }),
      () => publish(runtime, by, { ...revision, audience: raised }),
      () => createShareLink(runtime, by, { slug: 'owned' }),
    ]) {
      expect(await code(opening())).toBe('forbidden')
      expect(await state()).toEqual(before)
    }
    expect(await code(setDelegatedAudience(runtime, by, null, 'owned', { internalAccess: 'reader' }))).toBe(
      'allowed',
    )
    // A restore would resume the internal audience.
    await deleteArtefact(runtime, by, 'owned', id)
    expect(await code(restoreDeletedArtefact(runtime, by, 'owned', id))).toBe('forbidden')
    const kept = await contextualDocument({
      slug: 'closed',
      context: a,
      owner: 'owner',
      internalAccess: 'reader',
    })
    expect(await code(setDelegatedAudience(runtime, by, null, 'closed', { internalAccess: 'none' }))).toBe(
      'allowed',
    )
    await deleteArtefact(runtime, by, 'closed', kept)
    expect(await code(restoreDeletedArtefact(runtime, by, 'closed', kept))).toBe('allowed')
    // The grant of an internal group needs no power: its members already belong inside.
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
    const granted = await contextualDocument({ slug: 'team', context: a, owner: 'owner', grants: [team] })
    await deleteArtefact(runtime, by, 'team', granted)
    expect(await code(restoreDeletedArtefact(runtime, by, 'team', granted))).toBe('allowed')
  })

  it('show a Manager that groups hold access without naming them', async () => {
    const grants = [{ reference: 'grp-team', affiliation: 'internal', access: 'reader' }] as const
    await contextualDocument({
      slug: 'owned',
      context: a,
      owner: 'owner',
      internalAccess: 'editor',
      grants: [...grants],
    })
    const by = await contextualActor('owner', owning)
    // No directory exchange: a query would fail on the missing one.
    const context = { actor: by, groups: null }
    const { artefact, audience } = await artefactView(runtime, context, 'owned')
    expect([artefact.scope, audience]).toEqual(['groups', undefined])
    expect(JSON.stringify(await getArtefact(runtime, context, 'owned'))).not.toContain('grp-team')
    expect((await catalogueFacets(runtime, context, 'grp-team')).groups).toEqual([])
    expect(await selectableGroup(context, 'grp-team')).toBe(false)
    const change = (input: object) => setDelegatedAudience(runtime, by, null, 'owned', input)
    expect(await change({ internalAccess: 'reader' })).toMatchObject({ internalAccess: 'reader', groups: [] })
    const member = await contextualActor('user-1', { groups: ['grp-team'] })
    expect((await decided(member, 'owned')).access).toBe('reader')
  })

  it('never create through the paths of version 1, nor say whether the slug is free', async () => {
    await contextualDocument({ slug: 'hidden', context: b, owner: 'someone' })
    const by = await contextualActor('owner', owning)
    const answers = async (slug: string) =>
      Promise.all(
        [
          publish(runtime, by, { slug, files: [page], mode: 'replace' }),
          createUploads(runtime, by, { slug, files: [{ path: 'x.txt', size: 1, sha256: '1'.repeat(64) }] }),
        ].map((attempt) => attempt.catch(({ code, message }) => ({ code, message }))),
      )
    const before = await state()
    const free = await answers('free')
    expect(free).toEqual(await answers('hidden'))
    expect(free.map((answer) => 'code' in answer && answer.code)).toEqual(['conflict', 'conflict'])
    expect(await state()).toEqual(before)
  })
})

describe('one publication by slug', () => {
  // The operation of one call, with the context its audit entry would name.
  function operating(actor: ContextualProjection) {
    const bound: { context: string | null } = { context: null }
    const bindContext = (ref: string) => {
      expect([null, ref]).toContain(bound.context)
      bound.context = ref
    }
    return {
      bound,
      operation: { actor, operationId: 'op', bindContext, groups: null as never, subjects: null as never },
    }
  }
  const both = { contexts: [attached(a, { create: true }), attached(b, { create: true })] }
  const content = { slug: 'doc', files: [page], mode: 'merge' as const }

  it('creates in the chosen context, then revises there whatever the actor may create', async () => {
    const run = async (input: Parameters<typeof publishInContext>[2], facts: Partial<Facts> = both) => {
      const { operation, bound } = operating(await contextualActor('owner', facts))
      const outcome = await publishInContext(runtime, operation, input).catch(
        ({ reason, code: refused }) => reason ?? refused,
      )
      return typeof outcome === 'string' ? [outcome, bound.context] : [outcome.revision, outcome.context]
    }
    expect(await run(content)).toEqual(['context_required', null])
    expect(await run({ ...content, context: b })).toEqual([1, b])
    expect(await run(content)).toEqual([2, b])
    expect(await run({ ...content, context: b, expectedRevision: 2 })).toEqual([3, b])
    expect(await run(content, { contexts: [attached(b), attached(a, { create: true })] })).toEqual([4, b])
    const before = await state()
    expect(await run({ ...content, context: a })).toEqual(['context_change_refused', b])
    expect(await run({ ...content, context: [b] })).toEqual(['context_not_single', b])
    expect(await run({ ...content, expectedRevision: 1 })).toEqual(['conflict', b])
    expect(await run({ ...content, audience: { visibility: 'private' } })).toEqual(['invalid_input', b])
    // Detached, the recorded owner is anyone else: the slug is only unavailable.
    expect(await run(content, { contexts: [attached(a, { create: true })] })).toEqual(['conflict', a])
    expect(await state()).toEqual(before)
  })

  it('prepares and stores files for the document it revises', async () => {
    await contextualDocument({ slug: 'doc', context: b, owner: 'owner' })
    const { operation } = operating(await contextualActor('owner', both))
    const files = [{ path: 'x.txt', size: 1, sha256: '1'.repeat(64) }]
    expect(await prepareInContext(runtime, operation, { slug: 'doc', files })).toMatchObject({ context: b })
    const refused = prepareInContext(runtime, operation, { slug: 'doc', files, context: a })
    expect(await code(refused)).toBe('invalid_input')
    const fresh = operating(operation.actor).operation
    expect(await prepareInContext(runtime, fresh, { slug: 'new', files, context: a })).toMatchObject({
      context: a,
    })
    const stored = await db.prepare('SELECT slug, context_ref FROM uploads ORDER BY slug').all()
    expect(stored.results).toEqual([
      { slug: 'doc', context_ref: b },
      { slug: 'new', context_ref: a },
    ])
  })

  it('commits an upload only in the context it was prepared for, and stores nothing otherwise', async () => {
    const admin = { administration: { global: true, scopes: [] } }
    const actor = await contextualActor('owner', admin)
    const file = { path: 'x.txt', size: 1, sha256: '1'.repeat(64) }
    const prepare = async () => {
      const prepared = await prepareInContext(runtime, operating(actor).operation, {
        slug: 'doc',
        files: [file],
      })
      await db.prepare("UPDATE uploads SET state = 'stored' WHERE state = 'pending'").run()
      return prepared.files.map(({ path, uploadId }) => ({ path, uploadId }))
    }
    const blobs = async () => (await runtime.env.BLOBS.list()).objects.map(({ key }) => key)
    // With a new inline file, which a refusal must not leave behind.
    const revise = (uploads: { path: string; uploadId: string }[], inline: string) => {
      const files = [...uploads, { path: 'inline.txt', content: inline }]
      const { operation } = operating(actor)
      return publishInContext(runtime, operation, { ...content, files, expectedRevision: 1 })
    }
    // The slug goes to another document at the same revision, which the same person may edit.
    const replace = async (context: string | null, at?: string) => {
      await db.prepare("UPDATE artefacts SET slug = 'moved-' || id WHERE slug = 'doc'").run()
      await contextualDocument({ slug: 'doc', context, owner: 'owner', ...(at && { at }) })
    }
    for (const [from, to] of [
      [{ context: b }, { context: a }],
      [{ context: b }, { context: null }],
      [{ context: null }, { context: a }],
      [{ context: null }, { context: a, at: 'another-instance' }],
      [{ context: a }, { context: a, at: 'another-instance' }],
    ] as { context: string | null; at?: string }[][]) {
      await replace(from.context)
      const late = await prepare()
      await replace(to.context, to.at)
      const before = [await state(), await blobs()]
      expect(await code(revise(late, `never stored ${JSON.stringify([from, to])}`))).toBe('not_found')
      expect([await state(), await blobs()]).toEqual(before)
    }
    // A document of another instance takes inline files only, so no upload can leave it.
    await replace(a, 'another-instance')
    const before = await state()
    expect(await code(prepare())).toBe('conflict')
    expect(await state()).toEqual(before)
    const { operation } = operating(actor)
    expect(await publishInContext(runtime, operation, content)).toMatchObject({ revision: 2, context: null })
    // The same document, with a context or with none.
    for (const context of [a, null]) {
      await replace(context)
      expect(await revise(await prepare(), `kept ${context}`)).toMatchObject({ revision: 2, context })
    }
    // Neither lends an upload more than its hour.
    await replace(a)
    const expired = await prepare()
    await db.prepare('UPDATE uploads SET expires_at = 1').run()
    const stored = await blobs()
    expect(await code(revise(expired, 'too late'))).toBe('not_found')
    expect(await blobs()).toEqual(stored)
  })

  it.each(['purged', 'renamed'])('gives a %s document’s uploads to no replacement', async (change) => {
    const actor = await contextualActor('owner', { administration: { global: true, scopes: [] } })
    const file = { path: 'x.txt', size: 1, sha256: '1'.repeat(64) }
    const prepare = (target = runtime) =>
      prepareInContext(target, operating(actor).operation, { slug: 'doc', files: [file] })
    // A stored upload for a document without a context, which then leaves the slug.
    const plain = await contextualDocument({ slug: 'doc', context: null, owner: 'owner' })
    const [{ path, uploadId }] = (await prepare()).files
    await db.prepare("UPDATE uploads SET state = 'stored'").run()
    const rename = (id: string, slug: string) =>
      db.prepare('UPDATE artefacts SET slug = ? WHERE id = ?').bind(slug, id).run()
    // The chosen document goes after it was read and before the first batch; the plain one takes its slug.
    const swapping = async () => {
      await rename(plain, 'aside')
      const id = await contextualDocument({ slug: 'doc', context: a, owner: 'owner', at: 'another-instance' })
      let swapped: unknown[] | undefined
      const DB = {
        prepare: (sql: string) => db.prepare(sql),
        batch: async (statements: D1PreparedStatement[]) => {
          if (!swapped) {
            if (change === 'purged') await db.prepare('DELETE FROM artefacts WHERE id = ?').bind(id).run()
            else await rename(id, `left-${id}`)
            await rename(plain, 'doc')
            swapped = await state()
          }
          return db.batch(statements)
        },
      } as unknown as D1Database
      return { target: { ...runtime, env: { ...runtime.env, DB } }, after: () => swapped }
    }
    const blobs = async () => (await runtime.env.BLOBS.list()).objects.map(({ key }) => key)
    const stored = await blobs()
    const issuing = await swapping()
    expect(await code(prepare(issuing.target))).toBe('conflict')
    expect(await state()).toEqual(issuing.after())
    const publishing = await swapping()
    const files = [
      { path, uploadId },
      { path: 'inline.txt', content: `never stored, ${change}` },
    ]
    const revision = { ...content, files, expectedRevision: 1 }
    const { operation } = operating(actor)
    expect(await code(publishInContext(publishing.target, operation, revision))).toBe('not_found')
    expect(await state()).toEqual(publishing.after())
    expect(await blobs()).toEqual(stored)
    // The document it was prepared for still takes it.
    expect(await publishInContext(runtime, operating(actor).operation, revision)).toMatchObject({
      revision: 2,
    })
  })

  it('moves an upload between creation and revision only within one context', async () => {
    const actor = await contextualActor('owner', { ...both, administration: { global: true, scopes: [] } })
    const file = { path: 'x.txt', size: 1, sha256: '1'.repeat(64) }
    const prepare = async (context?: string) => {
      const input = { slug: 'doc', files: [file], ...(context && { context }) }
      const { files } = await prepareInContext(runtime, operating(actor).operation, input)
      await db.prepare("UPDATE uploads SET state = 'stored'").run()
      return files.map(({ path, uploadId }) => ({ path, uploadId }))
    }
    const send = (files: { path: string; uploadId: string }[], extra = {}) =>
      publishInContext(runtime, operating(actor).operation, { ...content, files, ...extra })
    const free = () => db.prepare("UPDATE artefacts SET slug = 'left-' || id WHERE slug = 'doc'").run()
    const created = await prepare(a)
    for (const seed of [{ context: b }, { context: null }, { context: a, at: 'another-instance' }]) {
      await contextualDocument({ slug: 'doc', owner: 'owner', ...seed })
      expect(await code(send(created))).toBe('not_found')
      await free()
    }
    await contextualDocument({ slug: 'doc', context: a, owner: 'owner' })
    expect(await send(created)).toMatchObject({ revision: 2, context: a })
    await free()
    await contextualDocument({ slug: 'doc', context: null, owner: 'owner' })
    const plain = await prepare()
    await free()
    expect(await code(send(plain, { context: a }))).toBe('not_found')
  })

  it('never turns a revision into a creation when the slug is freed during the call', async () => {
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'owner' })
    const { operation } = operating(
      await contextualActor('owner', { contexts: [attached(b, { create: true })] }),
    )
    const freeing = {
      prepare(sql: string) {
        if (!sql.startsWith('SELECT id FROM artefacts WHERE slug = ?1')) return db.prepare(sql)
        const bind = (slug: string) => ({
          first: async () => {
            await db.prepare("UPDATE artefacts SET slug = 'moved' WHERE id = ?").bind(id).run()
            return db.prepare(sql).bind(slug).first()
          },
        })
        return { bind }
      },
      batch: (statements: D1PreparedStatement[]) => db.batch(statements),
    } as unknown as D1Database
    const target = { ...runtime, env: { ...runtime.env, DB: freeing } }
    expect(await code(publishInContext(target, operation, content, undefined, id))).toBe('conflict')
    const slugs = await db.prepare('SELECT slug FROM artefacts').all()
    expect(slugs.results).toEqual([{ slug: 'moved' }])
  })

  it('limits inline files alike whether or not a hidden document holds their bytes', async () => {
    const secret = { path: 'index.html', content: 'held elsewhere' }
    const other = operating(await contextualActor('someone', both)).operation
    await publishInContext(runtime, other, { slug: 'hidden', context: a, files: [secret] })
    await contextualDocument({ slug: 'doc', context: b, owner: 'owner' })
    const { operation } = operating(await contextualActor('owner', { contexts: [attached(b)] }))
    const config = { ...runtime.config, maxBlobWritesPerCall: 1 }
    const attempt = (guess: string) => {
      const files = [
        { path: 'a.txt', content: guess },
        { path: 'b.txt', content: 'mine' },
      ]
      return code(publishInContext({ ...runtime, config }, operation, { ...content, files }))
    }
    expect(await attempt('held elsewhere')).toBe('too_large')
    expect(await attempt('held nowhere')).toBe('too_large')
  })

  it('answers alike for a hidden document and a free slug, and never writes to a replacement', async () => {
    const id = await contextualDocument({ slug: 'hidden', context: b, owner: 'someone' })
    const answer = async (
      slug: string,
      input: object = {},
      expectedId?: string,
      facts: Partial<Facts> = {},
    ) => {
      const actor = await contextualActor('owner', { contexts: [attached(a)], ...facts })
      const call = { slug, files: [page], ...input }
      return publishInContext(runtime, operating(actor).operation, call, undefined, expectedId).catch(
        ({ code, message, reason }) => ({ code, message, reason }),
      )
    }
    for (const input of [{}, { context: b }, { delete: ['x'] }, { expectedRevision: 3 }])
      expect(await answer('hidden', input)).toEqual(await answer('free', input))
    // The slug moved while the request waited for its lookup.
    const admin = { administration: { global: true, scopes: [] }, contexts: [attached(a, { create: true })] }
    const before = await state()
    expect(await answer('free', {}, id, admin)).toMatchObject({ code: 'conflict' })
    expect(await answer('hidden', {}, 'another', admin)).toMatchObject({ code: 'conflict' })
    expect(await answer('hidden', {}, noDocument, admin)).toMatchObject({ code: 'conflict' })
    expect(await state()).toEqual(before)
  })

  it('refuses a Reader without a word about contexts they do not hold', async () => {
    await contextualDocument({ slug: 'doc', context: b, owner: 'someone', internalAccess: 'reader' })
    const reader = await contextualActor('user-1', { contexts: [attached(b, { receive_internal: true })] })
    for (const context of [undefined, a, b]) {
      const { operation } = operating(reader)
      expect(await code(publishInContext(runtime, operation, { ...content, context }))).toBe('forbidden')
    }
  })
})

describe('external readers', () => {
  it('read and take part in shared threads only', async () => {
    const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
    const id = await contextualDocument({
      slug: 'shared',
      context: a,
      owner: 'owner',
      internalAccess: 'manager',
      grants: [partners],
    })
    const owner = await contextualActor('owner', { contexts: [attached(a)] })
    const inside = await addComment(db, owner, { slug: 'shared', body: 'Inside', scope: 'internal' })
    await addComment(db, owner, { slug: 'shared', body: 'Shared', scope: 'shared' })
    const facts = { affiliation: 'external' as const, contexts: [attached(a)] }
    const guest = await contextualActor('guest', { ...facts, groups: ['grp-partners'] })
    expect((await decided(guest, 'shared')).access).toBe('reader')
    const before = await state()
    expect(JSON.stringify(await listComments(db, guest, { slug: 'shared' }))).not.toContain(inside.id)
    expect(await code(getNotes(runtime, guest, 'shared'))).toBe('forbidden')
    expect(await getArtefact(runtime, { actor: guest, groups: null }, 'shared')).not.toHaveProperty(
      'hasNotes',
    )
    for (const attempt of [
      () => addComment(db, guest, { slug: 'shared', body: 'No', scope: 'internal' }),
      () => publish(runtime, guest, { slug: 'shared', files: [page], mode: 'merge' }),
      () => deleteArtefact(runtime, guest, 'shared', id),
    ])
      expect(await code(attempt())).toBe('forbidden')
    expect(await state()).toEqual(before)
    expect(await code(addComment(db, guest, { slug: 'shared', body: 'Yes' }))).toBe('allowed')
    // The same person outside the group has no way in, whatever their context.
    expect((await decided(await contextualActor('guest', facts), 'shared')).access).toBeNull()
  })
})
