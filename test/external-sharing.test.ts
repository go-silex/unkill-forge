import { describe, expect, it } from 'vitest'
import type { Actor } from '../src/core/actor-projection'
import { prepareAudience } from '../src/core/artefact-grants'
import { prepareDelegatedGrants } from '../src/core/delegated-grants'
import {
  checkExternalOpening,
  type ExternalRoute,
  externalOpeningGuard,
  opens,
  restoredRoutes,
} from '../src/core/external-sharing'
import type { ExternalSharing } from '../src/settings'
import {
  artefact,
  db,
  delegated,
  grantLocal,
  grantReference,
  localGroup,
  localMember,
  seedFounder,
} from './actor-projection-helpers'
import { setupStorage } from './http'

setupStorage()

const restricted: ExternalSharing = { restricted: true, group: 'sharing' }

// Runs the guard with a write that stands for the operation, as a mutation batch does.
async function attempt(
  actor: Actor,
  id: string,
  routes: Partial<Record<ExternalRoute, string>>,
  params: unknown[] = [],
  policy: ExternalSharing = restricted,
) {
  const guard = externalOpeningGuard(db, { externalSharing: policy }, actor, 10, id, routes, params)
  const write = db.prepare("UPDATE artefacts SET title = 'changed' WHERE id = ?").bind(id)
  try {
    await db.batch(guard ? [guard, write] : [write])
  } catch (error) {
    checkExternalOpening(error)
    throw error
  }
  return db
    .prepare(
      "SELECT json_extract(detail_json, '$.routes') AS routes FROM audit_log WHERE artefact_id = ? AND action = 'artefact.external_open'",
    )
    .bind(id)
    .all<{ routes: string }>()
    .then(({ results }) => results.map(({ routes }) => JSON.parse(routes) as ExternalRoute[]))
}

const title = (id: string) => db.prepare('SELECT title FROM artefacts WHERE id = ?').bind(id).first('title')
const groups = (...entries: [string, string][]) =>
  prepareAudience({ groups: entries.map(([group, access]) => ({ group, access: access as 'reader' })) })
    .groupsJson

async function people() {
  await seedFounder()
  const sharer = await localMember('sharer')
  const owner = await localMember('owner')
  const admin = await localMember('admin', { role: 'admin' })
  await localGroup('sharing', [sharer.id])
  await localGroup('client-a', [], 'external')
  await localGroup('client-b', [], 'external')
  await localGroup('team', [])
  return { sharer, owner, admin }
}

describe('external route decision', () => {
  it('adds nothing when the restriction is off', async () => {
    const { owner } = await people()
    const id = await artefact({ owner: owner.id })
    expect(
      externalOpeningGuard(db, { externalSharing: { restricted: false } }, owner, 1, id, {
        public: opens.visibility("'public'"),
      }),
    ).toBeNull()
    expect(
      await attempt(owner, id, { public: opens.visibility("'public'") }, [], { restricted: false }),
    ).toEqual([])
    expect(await title(id)).toBe('changed')
  })

  it('refuses a new route as a whole without the capability, owners and admins included', async () => {
    const { owner, admin } = await people()
    const id = await artefact({ owner: owner.id })
    for (const actor of [owner, admin])
      await expect(attempt(actor, id, { public: opens.visibility("'public'") })).rejects.toMatchObject({
        code: 'forbidden',
      })
    expect(await title(id)).not.toBe('changed')
    // Nothing opens: the same actors write without the capability.
    expect(await attempt(owner, id, { public: opens.visibility("'private'") })).toEqual([])
    expect(await title(id)).toBe('changed')
  })

  it('records the channels a capable actor opens, without group data', async () => {
    const { sharer } = await people()
    const id = await artefact()
    const requested = groups(['client-a', 'reader'], ['team', 'editor'])
    expect(
      await attempt(sharer, id, { public: opens.visibility('?6'), group: opens.localGroups('?7') }, [
        'public',
        requested,
      ]),
    ).toEqual([['public', 'group']])
    const detail = await db
      .prepare('SELECT detail_json FROM audit_log WHERE artefact_id = ?')
      .bind(id)
      .first('detail_json')
    expect(detail).not.toMatch(/client|team/)
  })

  it('checks each external group on its own, not a count or the existing exposure', async () => {
    const { owner } = await people()
    const id = await artefact({ owner: owner.id, visibility: 'public' })
    await grantLocal(id, 'client-a', 'reader')
    const route = { group: opens.localGroups('?6') }
    // Replacing A with B keeps the count but opens B, even on a public artefact.
    await expect(attempt(owner, id, route, [groups(['client-b', 'reader'])])).rejects.toMatchObject({
      code: 'forbidden',
    })
    // Keeping A, changing internal grants and saving the same public visibility open nothing.
    expect(
      await attempt(owner, id, { ...route, public: opens.visibility('?7') }, [
        groups(['client-a', 'reader'], ['team', 'manager']),
        'public',
      ]),
    ).toEqual([])
  })

  it('keeps an archived external grant without a check', async () => {
    const { owner } = await people()
    await localGroup('client-old', [], 'external', 'archived')
    const id = await artefact({ owner: owner.id })
    await grantLocal(id, 'client-old', 'reader')
    expect(
      await attempt(owner, id, { group: opens.localGroups('?6') }, [groups(['client-old', 'reader'])]),
    ).toEqual([])
  })

  it('treats a missing or archived designated group as nobody', async () => {
    const { sharer } = await people()
    const id = await artefact()
    const route = { public: opens.visibility("'public'") }
    await expect(attempt(sharer, id, route, [], { restricted: true })).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(
      attempt(sharer, id, route, [], { restricted: true, group: 'missing' }),
    ).rejects.toMatchObject({
      code: 'forbidden',
    })
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'sharing'").run()
    await expect(attempt(sharer, id, route)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('tells a new share link or short link target from an existing one', async () => {
    const { owner, sharer } = await people()
    const id = await artefact({ owner: owner.id, visibility: 'public' })
    await db.batch([
      db
        .prepare(`INSERT INTO share_links (id, artefact_id, label, key_hash, key_sealed, created_by, created_at)
        VALUES ('share-1', ?1, NULL, 'h1', 's1', 'owner', 1), ('share-2', ?1, NULL, 'h2', 's2', 'owner', 1)`)
        .bind(id),
      db.prepare(`INSERT INTO short_links (id, code, target_url, share_link_id, created_by, created_at, updated_by, updated_at)
        VALUES ('short-1', 'go', NULL, 'share-1', 'owner', 1, 'owner', 1)`),
    ])
    const short = (target: string) => ({ short_link: opens.shortLink("'short-1'", target) })
    expect(await attempt(owner, id, short("'share-1'"))).toEqual([])
    expect(await attempt(owner, id, short('NULL'))).toEqual([])
    await expect(attempt(owner, id, short("'share-2'"))).rejects.toMatchObject({ code: 'forbidden' })
    await expect(attempt(owner, id, { share_link: opens.shareLink("'share-2'") })).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await attempt(sharer, id, { share_link: opens.shareLink("'share-2'") })).toEqual([['share_link']])
  })

  it('counts every route a restored artefact would resume', async () => {
    const { owner, admin } = await people()
    const internal = await artefact({ owner: owner.id, internal: 'reader' })
    await grantLocal(internal, 'team', 'reader')
    await localGroup('client-old', [], 'external', 'archived')
    await grantLocal(internal, 'client-old', 'reader')
    expect(await attempt(admin, internal, restoredRoutes)).toEqual([])
    const exposed = await artefact({ owner: owner.id })
    await grantLocal(exposed, 'client-a', 'reader')
    await expect(attempt(admin, exposed, restoredRoutes)).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('delegated external route decision', () => {
  const instance = "'forge-example'"
  const writes = (...entries: [string, 'internal' | 'external'][]) =>
    prepareDelegatedGrants(
      entries.map(([reference, affiliation]) => ({ reference, affiliation, access: 'reader' })),
    )

  it('takes the capability from the operation facts only', async () => {
    await seedFounder()
    const id = await artefact()
    await grantReference(id, 'ref-a', 'reader', 'external')
    const route = { group: opens.delegatedGroups('?6', instance) }
    const policy: ExternalSharing = { restricted: true }
    const without = await delegated('user-1', { groups: ['sharing'] })
    const service = await delegated('robot-1', {}, 'service')
    for (const actor of [without, service])
      await expect(attempt(actor, id, route, [writes(['ref-b', 'external'])], policy)).rejects.toMatchObject({
        code: 'forbidden',
      })
    // An existing external reference and a new internal one open nothing.
    expect(
      await attempt(without, id, route, [writes(['ref-a', 'external'], ['ref-c', 'internal'])], policy),
    ).toEqual([])
    const capable = await delegated('user-2', { external_sharing: true })
    expect(await attempt(capable, id, route, [writes(['ref-b', 'external'])], policy)).toEqual([['group']])
  })
})
