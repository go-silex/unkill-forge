import { describe, expect, it } from 'vitest'
import type { ContextFacts } from '../src/core/actor-confirmation'
import { accessLevel } from '../src/core/artefact-access'
import { head } from '../src/core/artefact-head'
import { deleteArtefact, listDeletedArtefacts, restoreDeletedArtefact } from '../src/core/artefacts'
import { catalogueCounts } from '../src/core/catalogue'
import { setDelegatedAudience } from '../src/core/delegated-audience'
import { hashSecret } from '../src/core/index'
import { db, inheriting } from './actor-projection-helpers'
import { delegatedDirectory, type Person } from './delegated-directory'
import { type DocumentSeed, delegatedActor, delegatedDocument, deletion } from './delegated-documents'
import {
  mcp,
  putUpload,
  racing,
  runtime,
  setupDelegatedOperations,
  sha256,
  token,
  toolResult,
} from './delegated-operation-harness'
import { setupStorage } from './http'

// The one choice a document has about the ranks its context gives: who may change it, with which power, and
// what it leaves in place.
setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
const page = { path: 'index.html', content: '<p>Synthetic</p>' }
const at = (facts: Partial<ContextFacts> = {}) => ({ contexts: [inheriting(a, facts)] })
const document = (seed: Partial<DocumentSeed> = {}) =>
  delegatedDocument({ slug: 'doc', context: a, owner: 'user-owner', ...seed })
const link = async (id: string) =>
  db
    .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
      SELECT ?1, id, ?2, 'sealed', created_by, 1 FROM artefacts WHERE id = ?3`)
    .bind(crypto.randomUUID(), await hashSecret(crypto.randomUUID()), id)
    .run()
const inherits = () => db.prepare("SELECT inherits_access FROM artefacts WHERE slug = 'doc'").first()
// Everything a refused write could have changed.
const state = async () =>
  (
    await db.batch(
      ['artefacts', 'revisions', 'artefact_grants', 'uploads', 'share_links', 'members'].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`),
      ),
    )
  ).map(({ results }) => results)
const choices = async () => {
  const { results } = await db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.inherited_access' ORDER BY rowid")
    .all<{ detail_json: string }>()
  return results.map(({ detail_json }) => JSON.parse(detail_json))
}
const verdict = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'allowed',
    (error: { extra?: { reason?: string }; code?: string }) =>
      error.extra?.reason ?? error.code ?? String(error),
  )
// The rank a colleague who holds Reader in the context has on the document, and whether they see it listed.
async function colleague() {
  const actor = await delegatedActor('user-colleague', at({ inherited_rank: 'reader' }))
  const listed = (await catalogueCounts(runtime, actor))?.all
  return [accessLevel((await head(db, 'doc', actor))?.rank ?? 0), listed]
}

// One person's assistant, with the facts and groups the application gives them.
async function assistant(facts: Partial<ContextFacts>, person: Partial<Person> = {}) {
  const people: Record<string, Person> = {
    'user-owner': { label: 'Owner', contexts: [inheriting(a, facts)], ...person },
  }
  const { target } = delegatedDirectory({
    people,
    groups: { 'grp-team': 'internal', 'grp-partners': 'external' },
  })
  const bearer = await token('user-owner')
  const hold = (next: Partial<ContextFacts>) => {
    people['user-owner'].contexts = [inheriting(a, next)]
  }
  const call = async (name: string, args: object) =>
    (await toolResult(await mcp(bearer, name, args, 'tools/call', target))).value
  return { call, hold, target }
}

describe('on an existing document', () => {
  it('goes off without a power, and names what still opens the document', async () => {
    const id = await document({ visibility: 'public', grants: [team, partners] })
    await link(id)
    const { call } = await assistant({})
    const before = await state()
    expect(await call('set_audience', { slug: 'doc', inheritsAccess: false })).toEqual({
      visibility: 'public',
      inheritsAccess: false,
      remaining: ['public', 'groups', 'share_links'],
    })
    const after = await state()
    expect(after.slice(1)).toEqual(before.slice(1))
    expect(await inherits()).toEqual({ inherits_access: 0 })
    expect(await call('set_audience', { slug: 'doc', visibility: 'private' })).toEqual({
      visibility: 'private',
      inheritsAccess: false,
    })
    expect(await colleague()).toEqual([null, 0])
    expect(await choices()).toEqual([{ before: true, after: false }])
  })

  it('goes on only with the power to open internally, checked again in the write', async () => {
    await document({ inheritsAccess: false })
    const { call, hold } = await assistant({ create: true, open_identified: true, open_anonymous: true })
    const before = await state()
    const open = { slug: 'doc', inheritsAccess: true }
    expect(await call('set_audience', open)).toMatchObject({ reason: 'power_missing' })
    // What is already so needs nothing.
    expect(await call('set_audience', { slug: 'doc', inheritsAccess: false })).toMatchObject({
      remaining: [],
    })
    expect((await state()).slice(0, 5)).toEqual(before.slice(0, 5))
    expect(await colleague()).toEqual([null, 0])
    hold({ target_internal: true })
    expect(await call('set_audience', open)).toEqual({ visibility: 'private', inheritsAccess: true })
    expect(await colleague()).toEqual(['reader', 1])
    expect((await choices()).at(-1)).toEqual({ before: false, after: true })
    expect(await call('set_audience', { ...open, internalAccess: 'none' })).toMatchObject({
      reason: 'inherited_access_fixed',
    })
    // The choice was on when it was read, and is turned off before the write: nothing comes back on.
    const racer = racing(() => db.prepare('UPDATE artefacts SET inherits_access = 0').run())
    const owner = await delegatedActor('user-owner', at())
    const late = setDelegatedAudience(racer, owner, null, 'doc', { inheritsAccess: true })
    expect(await verdict(late)).toBe('power_missing')
    expect(await inherits()).toEqual({ inherits_access: 0 })
  })

  it('is refused once a share link opened or stopped opening the document meanwhile', async () => {
    const id = await document()
    const owner = await delegatedActor('user-owner', at({ open_anonymous: true }))
    const off = (on = runtime, change = {}) =>
      setDelegatedAudience(on, owner, null, 'doc', { inheritsAccess: false, ...change })
    expect(await verdict(off(racing(() => link(id))))).toBe('conflict')
    const revoke = () => db.prepare('UPDATE share_links SET revoked_at = 1').run()
    expect(await verdict(off(racing(revoke)))).toBe('conflict')
    expect([await inherits(), await choices()]).toEqual([{ inherits_access: 1 }, []])
    // The link the same change creates is no surprise.
    expect(await off(runtime, { shareLink: true })).toMatchObject({ remaining: ['share_links'] })
  })

  it('is a Manager’s choice, refused whole once the audience changed', async () => {
    await document()
    const editor = await delegatedActor('user-2', at({ inherited_rank: 'editor', target_internal: true }))
    const manager = await delegatedActor('user-3', at({ inherited_rank: 'manager', target_internal: true }))
    const off = { inheritsAccess: false }
    expect(await verdict(setDelegatedAudience(runtime, editor, null, 'doc', off))).toBe('forbidden')
    for (const change of ["visibility = 'public'", 'inherits_access = 0']) {
      const racer = racing(() => db.prepare(`UPDATE artefacts SET ${change}`).run())
      const late = setDelegatedAudience(racer, manager, null, 'doc', { ...off, visibility: 'private' })
      // The second change also takes the Manager's own inherited rank away.
      expect(await verdict(late)).toBe(change.startsWith('visibility') ? 'conflict' : 'not_found')
      await db.prepare("UPDATE artefacts SET visibility = 'private'").run()
    }
    expect(await choices()).toEqual([])
    await db.prepare('UPDATE artefacts SET inherits_access = 1').run()
    // It may end the access of the person who makes it.
    expect(await setDelegatedAudience(runtime, manager, null, 'doc', off)).toMatchObject({
      inheritsAccess: false,
      remaining: [],
    })
    expect(accessLevel((await head(db, 'doc', manager))?.rank ?? 0)).toBeNull()
  })
})

describe('on a new document', () => {
  const publish = (audience?: object, files: object[] = [page]) => ({
    slug: 'doc',
    context: a,
    files,
    ...(audience && { audience }),
  })

  it('needs the power to open internally only while it stays on', async () => {
    const { call, hold } = await assistant({ create: true })
    const before = await state()
    for (const audience of [undefined, {}, { inheritsAccess: true }])
      expect(await call('publish', publish(audience))).toMatchObject({ reason: 'power_missing' })
    expect(await state()).toEqual(before)
    hold({ target_internal: true })
    expect(await call('publish', publish({ inheritsAccess: false }))).toMatchObject({
      reason: 'context_not_allowed',
    })
    hold({ create: true })
    expect(await call('publish', publish({ inheritsAccess: false }))).toMatchObject({
      revision: 1,
      audience: { visibility: 'private', inheritsAccess: false, groups: [] },
    })
    expect(await colleague()).toEqual([null, 0])
    expect(await choices()).toEqual([{ before: true, after: false }])
    // A revision neither changes the choice nor accepts one.
    const revision = { ...publish(), mode: 'merge' }
    expect(await call('publish', { ...revision, audience: { inheritsAccess: true } })).toMatchObject({
      error: 'invalid_input',
    })
    expect(await call('publish', revision)).toMatchObject({ revision: 2 })
    expect(await inherits()).toEqual({ inherits_access: 0 })
  })

  it('is decided again at the publication, for the choice then sent', async () => {
    const { call, hold, target } = await assistant({ create: true })
    const files = [{ path: page.path, size: page.content.length, sha256: await sha256(page.content) }]
    const upload = { slug: 'doc', context: a, files }
    expect(await call('create_uploads', upload)).toMatchObject({ reason: 'power_missing' })
    const prepared = await call('create_uploads', { ...upload, inheritsAccess: false })
    const { path, uploadId, url } = prepared.files[0]
    expect(await putUpload(url, page.content, target)).toBe(204)
    const sent = [{ path, uploadId }]
    expect(await call('publish', publish(undefined, sent))).toMatchObject({ reason: 'power_missing' })
    hold({ target_internal: true })
    expect(await call('publish', publish({ inheritsAccess: false }, sent))).toMatchObject({
      reason: 'context_not_allowed',
    })
    hold({ create: true })
    expect(await call('publish', publish({ inheritsAccess: false }, sent))).toMatchObject({ revision: 1 })
    expect(await inherits()).toEqual({ inherits_access: 0 })
    expect(await call('create_uploads', { ...upload, inheritsAccess: false })).toMatchObject({
      error: 'invalid_input',
    })
  })
})

describe('restored from trash', () => {
  const administration = { global: true, scopes: [] }
  const trashed = async (seed: Partial<DocumentSeed>) => {
    const id = await document(seed)
    const admin = await delegatedActor('user-admin', { ...at(), administration })
    await deleteArtefact(runtime, admin, 'doc', id)
    return { id, admin }
  }
  const restore = (admin: Awaited<ReturnType<typeof delegatedActor>>) =>
    verdict(restoreDeletedArtefact(runtime, admin, 'doc'))

  it('stays off, without the power to open internally', async () => {
    const { id, admin } = await trashed({ inheritsAccess: false })
    const [{ access }] = (await listDeletedArtefacts(runtime, admin)).artefacts
    expect(access).toMatchObject({ inheritsAccess: false, refusal: null })
    expect(await restore(admin)).toBe('allowed')
    expect([await deletion(id), await inherits()]).toEqual([null, { inherits_access: 0 }])
    expect(await colleague()).toEqual([null, 0])
  })

  it.each([
    ['inherited access', { inheritsAccess: true }],
    ['public visibility', { inheritsAccess: false, visibility: 'public' }],
  ] as const)('needs the power of %s that comes back', async (_, seed) => {
    const { id, admin } = await trashed(seed)
    const [{ access }] = (await listDeletedArtefacts(runtime, admin)).artefacts
    expect(access).toMatchObject({ inheritsAccess: seed.inheritsAccess, refusal: 'power_missing' })
    expect(await restore(admin)).toBe('power_missing')
    expect(await deletion(id)).not.toBeNull()
  })

  it('needs the power of a share link that comes back', async () => {
    const id = await document({ inheritsAccess: false })
    await link(id)
    const admin = await delegatedActor('user-admin', { ...at({ target_internal: true }), administration })
    await deleteArtefact(runtime, admin, 'doc', id)
    expect(await restore(admin)).toBe('power_missing')
  })
})
