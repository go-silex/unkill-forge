import { expect, it } from 'vitest'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { setArtefactArchived } from '../src/core/artefacts'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { outsideHistory } from '../src/core/outside-history'
import { db, inheriting } from './actor-projection-helpers'
import { delegatedActor, delegatedDocument } from './delegated-documents'
import { runtime, setupDelegatedOperations } from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'

it('lists archived documents alone under the facts of the operation', async () => {
  const owner = await delegatedActor('owner', { contexts: [inheriting(a, { inherited_rank: 'manager' })] })
  const outsider = await delegatedActor('outsider', { contexts: [] })
  await delegatedDocument({ slug: 'kept', context: a, owner: 'owner' })
  await delegatedDocument({ slug: 'stored', context: a, owner: 'owner' })
  await setArtefactArchived(runtime, owner, 'stored', true)
  const slugs = async (actor: DelegatedProjection, query: string) =>
    (await searchArtefacts(runtime, actor, new URLSearchParams(query))).artefacts.map(({ slug }) => slug)
  expect(await slugs(owner, '')).toEqual(['kept'])
  expect(await slugs(owner, 'archived=1')).toEqual(['stored'])
  expect(await slugs(outsider, 'archived=1')).toEqual([])
  expect((await catalogueCounts(runtime, owner, true))?.all).toBe(1)
})

it('tells a delegated Manager of a group change without the group, its side or another person', async () => {
  const id = await delegatedDocument({ slug: 'shared', context: a, owner: 'owner' })
  const manager = await delegatedActor('owner', { contexts: [inheriting(a, { inherited_rank: 'manager' })] })
  const reader = await delegatedActor('reader', { contexts: [inheriting(a, { inherited_rank: 'reader' })] })
  const named = { group: 'secret', name: 'Secret client', affiliation: 'external', access: 'reader' }
  const entry = (at: number, action: string, detail: object) =>
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
        SELECT ?, ?, owner_id, ?, id, ? FROM artefacts WHERE slug = 'shared'`)
      .bind(crypto.randomUUID(), at, action, JSON.stringify(detail))
  await db.batch([
    entry(1, 'artefact.audience', { before: { groups: [] }, after: { groups: [named] } }),
    entry(2, 'artefact.audience', {
      before: { groups: [{ reference: 'grp-hidden', access: 'reader' }], hiddenGroups: 3 },
      after: { groups: [], hiddenGroups: 0 },
    }),
  ])
  const { events } = await outsideHistory(runtime, manager, id)
  expect(events).toEqual([
    { at: 2, opened: false, recipient: { kind: 'group', count: 1 }, by: 'self' },
    { at: 2, opened: false, recipient: { kind: 'group', count: 3 }, by: 'self' },
    { at: 1, opened: true, recipient: { kind: 'group', count: 1 }, by: 'self' },
  ])
  const admin = await delegatedActor('admin', { administration: { global: true, scopes: [] } })
  expect((await outsideHistory(runtime, admin, id)).events.map(({ by }) => by)).toEqual([null, null, null])
  expect((await outsideHistory(runtime, reader, id)).events).toEqual([])
})
