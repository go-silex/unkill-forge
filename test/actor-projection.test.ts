import { describe, expect, it } from 'vitest'
import {
  type Actor,
  externalSharingSql,
  isDelegated,
  projectContextualActor,
} from '../src/core/actor-projection'
import type { ArtefactAccess } from '../src/core/artefact-access'
import { requireMember } from '../src/core/artefact-access'
import type { Affiliation } from '../src/core/index'
import {
  artefact,
  bound,
  confirmation,
  db,
  delegated,
  grantLocal,
  grantReference,
  inheriting,
  localGroup,
  localMember,
  rank,
  seedFounder,
  unit,
} from './actor-projection-helpers'
import { setupStorage } from './http'

setupStorage()

type Example = {
  name: string
  affiliation?: Affiliation
  admin?: true
  owner?: true
  internal?: string
  visibility?: string
  grants?: { access: ArtefactAccess; member: boolean; affiliation?: Affiliation; archived?: true }[]
  expected: number
}
// The same situation stated once and built in each source: D1 rows standalone, facts and references
// delegated. Both must give the same rank. `internal` is the collective access: the level a standalone
// document stores, and delegated the rank inherited in its context, whatever level the document stores.
// An external person inherits none.
const examples: Example[] = [
  { name: 'internal access', internal: 'reader', expected: 1 },
  { name: 'group grant', grants: [{ access: 'editor', member: true }], expected: 2 },
  { name: 'grant to a group the actor left', grants: [{ access: 'manager', member: false }], expected: 0 },
  {
    name: 'highest source',
    internal: 'reader',
    grants: [
      { access: 'editor', member: true },
      { access: 'manager', member: true },
    ],
    expected: 3,
  },
  {
    name: 'archived group, other sources kept',
    internal: 'reader',
    grants: [{ access: 'manager', member: true, archived: true }],
    expected: 1,
  },
  { name: 'public', visibility: 'public', expected: 1 },
  { name: 'external and internal access', affiliation: 'external', internal: 'editor', expected: 0 },
  {
    name: 'external group',
    affiliation: 'external',
    grants: [{ access: 'reader', member: true, affiliation: 'external' }],
    expected: 1,
  },
  { name: 'active internal owner', owner: true, expected: 3 },
  { name: 'external owner', owner: true, affiliation: 'external', internal: 'editor', expected: 0 },
  { name: 'global administration', admin: true, expected: 3 },
]

describe('one actor projection for the document rank', () => {
  it.each(examples)('ranks “$name” alike from D1 and from confirmed facts', async (example) => {
    await seedFounder()
    const { affiliation = 'internal', grants = [] } = example
    const local = await localMember('local', { affiliation, role: example.admin ? 'admin' : 'member' })
    const groups = grants.map((_, index) => `grp-${index}`)
    const remote = await delegated('user-1', {
      affiliation,
      administration: { global: example.admin === true, scopes: [] },
      // The provider lists active groups only; an archived local group keeps its rows.
      groups: groups.filter((_, index) => grants[index]?.member && !grants[index]?.archived),
      ...(affiliation === 'internal' && {
        contexts: [inheriting(unit, { inherited_rank: (example.internal ?? 'none') as 'none' })],
      }),
    })
    const documents = []
    for (const actor of [local, remote]) {
      const id = await artefact({
        owner: example.owner ? actor.id : undefined,
        internal: actor === local ? example.internal : 'manager',
        visibility: example.visibility,
      })
      for (const [index, grant] of grants.entries()) {
        const group = groups[index] as string
        const recipient = grant.affiliation ?? 'internal'
        if (actor === local) {
          if (!(await db.prepare('SELECT 1 FROM groups WHERE id = ?').bind(group).first()))
            await localGroup(
              group,
              grant.member ? [local.id] : [],
              recipient,
              grant.archived ? 'archived' : 'active',
            )
          await grantLocal(id, group, grant.access)
        } else await grantReference(id, group, grant.access, recipient)
      }
      documents.push(await rank(actor, id))
    }
    expect(documents).toEqual([example.expected, example.expected])
  })

  it('takes no delegated right from local rows, and no local right from references', async () => {
    await seedFounder()
    // A stale local row for the same person: admin, member of a granted local group.
    const stale = await localMember('stale', { role: 'admin' })
    await localGroup('grp-1', [stale.id])
    const actor = await delegated('user-1', { groups: ['grp-1'] })
    const local = await artefact({ owner: stale.id })
    await grantLocal(local, 'grp-1', 'manager')
    expect(await rank(actor, local)).toBe(0)
    // A reference equal to a local group ID, and one of another instance, never match each other.
    const shared = await artefact()
    await grantReference(shared, 'grp-1', 'editor')
    const member = await localMember('member')
    await db
      .prepare("INSERT INTO group_members (group_id, member_id, added_at) VALUES ('grp-1', 'member', 1)")
      .run()
    expect(await rank(member, shared)).toBe(0)
    expect(await rank(member, local)).toBe(3)
    const foreign = await artefact()
    await grantReference(foreign, 'grp-1', 'editor', 'internal', 'forge-other')
    expect(await rank(actor, foreign)).toBe(0)
    expect(await rank(actor, shared)).toBe(2)
    // A reference recorded for the other affiliation, or a scope, confers nothing.
    const scoped = await delegated('user-2', { administration: { global: false, scopes: ['grp-2'] } })
    const external = await delegated('user-3', { affiliation: 'external', groups: ['grp-2'] })
    const other = await artefact()
    await grantReference(other, 'grp-2', 'manager')
    expect(await rank(scoped, other)).toBe(0)
    expect(await rank(external, other)).toBe(0)
  })

  it('never takes ownership from a local row occupying the reference ID', async () => {
    await seedFounder()
    const person = bound('user-1')
    const actor = await projectContextualActor(db, person, confirmation(person), '3')
    if (!actor) throw new Error('Expected an actor')
    await localMember(actor.id)
    const id = await artefact({ owner: actor.id })
    expect(await rank(actor, id)).toBe(0)
    await expect(actor.delegated.ensure.run()).rejects.toThrow()
  })

  it('lets current facts decide when the local row is inactive or stale', async () => {
    await seedFounder()
    // The local person was removed, yet the provider confirms them active in the group.
    await localMember('removed', { status: 'removed' })
    const id = await artefact()
    await grantReference(id, 'grp-1', 'editor')
    expect(await rank(await delegated('user-1', { groups: ['grp-1'] }), id)).toBe(2)
    // Losing the group removes that source only; the inherited rank still applies.
    const open = await artefact()
    await grantReference(open, 'grp-1', 'manager')
    const contexts = [inheriting(unit, { inherited_rank: 'reader' })]
    expect(await rank(await delegated('user-1', { contexts, groups: ['grp-1'] }), open)).toBe(3)
    expect(await rank(await delegated('user-1', { contexts }), open)).toBe(1)
  })

  it('suspends and restores ownership, and an intervening transfer wins', async () => {
    await seedFounder()
    for (const kind of ['human', 'service'] as const) {
      const owner = await delegated(`${kind}-owner`, { groups: ['grp-1'] }, kind)
      const id = await artefact({ owner: owner.id })
      await grantReference(id, 'grp-1', 'reader')
      // Group loss keeps Manager for an active internal owner. A service recorded as owner holds nothing
      // from it.
      expect(await rank(await delegated(`${kind}-owner`, {}, kind), id)).toBe(kind === 'service' ? 0 : 3)
      if (kind === 'service') continue
      // External or inactive suspends ownership; the reference stays.
      expect(await rank(await delegated(`${kind}-owner`, { affiliation: 'external' }), id)).toBe(0)
      const inactive = bound(`${kind}-owner`)
      expect(
        await projectContextualActor(db, inactive, confirmation(inactive, { status: 'inactive' }), '3'),
      ).toBe(null)
      expect(await db.prepare('SELECT owner_id FROM artefacts WHERE id = ?').bind(id).first('owner_id')).toBe(
        owner.id,
      )
      expect(await rank(await delegated(`${kind}-owner`), id)).toBe(3)
      // A transfer while suspended wins over reactivation.
      const next = await delegated('next-owner')
      await db.prepare('UPDATE artefacts SET owner_id = ? WHERE id = ?').bind(next.id, id).run()
      expect(await rank(await delegated(`${kind}-owner`), id)).toBe(0)
      expect(await rank(next, id)).toBe(3)
    }
  })

  it('projects no actor for unavailable facts or a service with administration', async () => {
    const human = bound('user-1')
    const service = bound('svc-1', 'service')
    expect(await projectContextualActor(db, human, confirmation(human, 'unavailable'), '3')).toBe(null)
    const admin = { administration: { global: true, scopes: [] } }
    expect(await projectContextualActor(db, service, confirmation(service, admin), '3')).toBe(null)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM members WHERE kind = 'delegated'").first('n')).toBe(0)
  })

  it('checks status, affiliation and administration from the facts', async () => {
    await seedFounder()
    await localMember('local-admin', { role: 'admin' })
    const member = await delegated('local-admin')
    expect(() => requireMember(member, 'internal')).not.toThrow()
    expect(() => requireMember(member, 'admin')).toThrow('An active admin is required')
    const external = await delegated('user-2', { affiliation: 'external' })
    expect(() => requireMember(external, 'internal')).toThrow('An active internal member is required')
    const admin = await delegated('user-3', { administration: { global: true, scopes: [] } })
    expect(() => requireMember(admin, 'admin')).not.toThrow()
  })
})

describe('external-sharing capability', () => {
  const capability = async (actor: Actor, group: string | null) =>
    db
      .prepare('SELECT '.concat(externalSharingSql(actor, '?1', '?2'), ' AS allowed'))
      .bind(...(isDelegated(actor) ? [] : [actor.id, group]))
      .first<number>('allowed')

  it('uses the designated active internal group standalone, and no group delegated', async () => {
    await seedFounder()
    const sharer = await localMember('sharer')
    const outsider = await localMember('outsider')
    const guest = await localMember('guest', { affiliation: 'external' })
    await localGroup('sharing', [sharer.id, guest.id])
    await localGroup('former', [sharer.id], 'internal', 'archived')
    expect(await capability(sharer, 'sharing')).toBe(1)
    expect(await capability(outsider, 'sharing')).toBe(0)
    expect(await capability(guest, 'sharing')).toBe(0)
    expect(await capability(sharer, 'former')).toBe(0)
    expect(await capability(sharer, null)).toBe(0)
    expect(await capability(sharer, 'missing')).toBe(0)
    // Delegated: membership of a local or provider group named like the designated one is irrelevant.
    expect(await capability(await delegated('sharer', { groups: ['sharing'] }), 'sharing')).toBe(0)
  })
})
