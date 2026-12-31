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

it('names links disabled together only when their number fits, and reads many old links once', async () => {
  const id = await delegatedDocument({ slug: 'linked', context: a, owner: 'owner' })
  const manager = await delegatedActor('owner', { contexts: [inheriting(a, { inherited_rank: 'manager' })] })
  let read = 0
  const measured = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        async all() {
          const result = await db
            .prepare(sql)
            .bind(...values)
            .all()
          read += result.meta.rows_read
          return result
        },
      }),
    }),
  } as unknown as D1Database
  const history = async () =>
    (await outsideHistory({ ...runtime, env: { ...runtime.env, DB: measured } }, manager, id)).events
  const link = (label: string, revokedAt: number) =>
    db
      .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, label, created_by, created_at, revoked_at)
        SELECT ?1, id, ?1, 'sealed', ?2, created_by, 1, ?3 FROM artefacts WHERE id = ?4`)
      .bind(crypto.randomUUID(), label, revokedAt, id)
  const closing = (at: number, count: number) =>
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
        SELECT ?, ?, owner_id, 'share.revoke_all', id, ? FROM artefacts WHERE id = ?`)
      .bind(crypto.randomUUID(), at, JSON.stringify({ count }), id)
  // Two closings of one link each at the same instant, then one of two links.
  await db.batch([link('A', 5), link('B', 5), closing(5, 1), closing(5, 1)])
  await db.batch([link('C', 6), link('D', 6), closing(6, 2)])
  expect((await history()).map(({ recipient }) => recipient)).toEqual([
    { kind: 'link', label: 'D' },
    { kind: 'link', label: 'C' },
    { kind: 'links', count: 1 },
    { kind: 'links', count: 1 },
  ])

  const old = 1000
  await db.batch([
    db
      .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
        INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at, revoked_at)
        SELECT 'old-' || i, a.id, 'old-' || i, 'sealed', a.created_by, 1, 10 + i FROM n, artefacts a WHERE a.id = ?2`)
      .bind(old, id),
    db
      .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
        INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
        SELECT 'old-' || i, 10 + i, a.owner_id, CASE i % 2 WHEN 0 THEN 'share.revoke' ELSE 'share.revoke_all' END,
          a.id, json_object('id', 'old-' || i, 'count', 1) FROM n, artefacts a WHERE a.id = ?2`)
      .bind(old, id),
  ])
  read = 0
  expect(await history()).toHaveLength(20)
  // Proportional to the links. One read of every link for every event would be a million rows.
  expect(read).toBeLessThan(old * 50)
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
