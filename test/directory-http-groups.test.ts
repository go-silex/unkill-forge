import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { head } from '../src/core/artefact-head'
import type { Member } from '../src/core/index'
import { directory } from './directory-http'
import { setupStorage } from './http'

setupStorage()
const db = (env as typeof env & { DB: D1Database }).DB
const one = { externalType: 'unit', externalId: 'one' }
const two = { externalType: 'unit', externalId: 'two' }
const json = async (response: Response) =>
  response.json() as Promise<{
    groupId: string
    memberId: string
    slug: string
    error: { code: string; message: string }
  }>

it('deduplicates slugs globally, preserves binding and slug through rename, archive and reactivation', async () => {
  const d = directory()
  const missing = await d.group('unit', 'absent', { status: 'archived' })
  expect(missing.status).toBe(200)
  expect(await json(missing)).toMatchObject({ archived: true, created: false })
  const first = await d.group('unit', 'one')
  const original = await json(first)
  expect(first.status).toBe(201)
  expect(original).toMatchObject({ slug: 'unit-research', created: true })
  const second = await d.group('unit', 'other', {}, 'beta')
  expect(second.status).toBe(201)
  expect(await json(second)).toMatchObject({ slug: 'unit-research-2' })
  const renamed = await d.group('unit', 'one', { name: 'Renamed', slugHint: 'ignored' })
  expect(await json(renamed)).toMatchObject({
    groupId: original.groupId,
    slug: original.slug,
    name: 'Renamed',
    created: false,
  })
  const mismatch = await d.group('unit', 'one', { affiliation: 'external' })
  expect(mismatch.status).toBe(409)
  expect(await json(mismatch)).toMatchObject({ error: { code: 'affiliation_immutable' } })
  const alice = await json(await d.member('alice'))
  expect((await d.put('/groups/unit/one/members', { subjects: ['alice'] })).status).toBe(200)
  const archived = await d.group('unit', 'one', { status: 'archived' })
  expect(await json(archived)).toMatchObject({ groupId: original.groupId, status: 'archived' })
  const removal = await db
    .prepare("SELECT member_id, detail_json FROM audit_log WHERE action = 'group.member.remove'")
    .first<{ member_id: string | null; detail_json: string }>()
  if (!removal) throw new Error('Missing archived membership audit event')
  expect(removal.member_id).toBeNull()
  expect(JSON.parse(removal.detail_json)).toEqual({
    id: original.groupId,
    slug: original.slug,
    memberId: alice.memberId,
    source: 'alpha',
  })
  expect(await json(await d.request('/groups/unit/one/members'))).toMatchObject({
    subjects: [],
    nextCursor: null,
  })
  const rejected = await d.put('/groups/unit/one/members', { subjects: ['alice'] })
  expect(rejected.status).toBe(409)
  expect(await json(rejected)).toMatchObject({ error: { code: 'group_archived' } })
  const active = await d.group('unit', 'one')
  expect(await json(active)).toMatchObject({
    groupId: original.groupId,
    slug: original.slug,
    status: 'active',
    created: false,
  })
  expect(await json(await d.request('/groups/unit/one/members'))).toMatchObject({ subjects: [] })
})

it('archive revokes effective group access while preserving the grant for reactivation', async () => {
  const d = directory()
  const member = await json(await d.member('reader', { affiliation: 'external' }))
  const group = await json(await d.group('unit', 'access', { affiliation: 'external' }))
  await d.put('/groups/unit/access/members', { subjects: ['reader'] })
  await db.batch([
    db
      .prepare(
        "INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, internal_access) VALUES ('a', 'access-test', 'Access test', 'private', 0, ?, 1, 1, 'none')",
      )
      .bind(member.memberId),
    db
      .prepare(
        "INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at) VALUES ('a', ?, 'reader', ?, 1)",
      )
      .bind(group.groupId, member.memberId),
  ])
  // Standalone ranking reads the member from D1 by ID alone.
  const reader = { id: member.memberId } as Member
  expect((await head(db, 'access-test', reader))?.rank).toBe(1)
  await d.group('unit', 'access', { affiliation: 'external', status: 'archived' })
  expect((await head(db, 'access-test', reader))?.rank).toBe(0)
  expect(await db.prepare("SELECT access FROM artefact_grants WHERE artefact_id = 'a'").first('access')).toBe(
    'reader',
  )
  await d.group('unit', 'access', { affiliation: 'external' })
  expect((await head(db, 'access-test', reader))?.rank).toBe(0)
  await d.put('/groups/unit/access/members', { subjects: ['reader'] })
  expect((await head(db, 'access-test', reader))?.rank).toBe(1)
})

it('replaces group members atomically, rejects foreign, removed and mismatched subjects, and supports empty sets', async () => {
  const d = directory()
  await d.group('unit', 'one')
  for (const subject of ['alice', 'bob', 'removed']) await d.member(subject)
  await d.member('removed', { status: 'removed' })
  await d.member('external', { affiliation: 'external' })
  await d.member('foreign', {}, 'beta')
  expect(await json(await d.put('/groups/unit/one/members', { subjects: ['alice', 'alice'] }))).toMatchObject(
    { added: 1, removed: 0, total: 1 },
  )
  const bad = await d.put('/groups/unit/one/members', { subjects: ['bob', 'foreign', 'removed'] })
  expect(bad.status).toBe(422)
  const error = await json(bad)
  expect(error.error.code).toBe('unprocessable')
  expect(error.error.message).toContain('foreign')
  expect(error.error.message).toContain('removed')
  const mismatch = await d.put('/groups/unit/one/members', { subjects: ['bob', 'external'] })
  expect(mismatch.status).toBe(409)
  expect(await json(mismatch)).toMatchObject({ error: { code: 'affiliation_mismatch' } })
  expect(await json(await d.request('/groups/unit/one/members'))).toMatchObject({ subjects: ['alice'] })
  expect(await json(await d.put('/groups/unit/one/members', { subjects: ['bob'] }))).toMatchObject({
    added: 1,
    removed: 1,
    total: 1,
  })
  expect(await json(await d.put('/groups/unit/one/members', { subjects: [] }))).toMatchObject({
    removed: 1,
    total: 0,
  })
  expect((await d.put('/groups/unit/missing/members', { subjects: [] })).status).toBe(404)
})

it('replaces only source-bound groups for a member, with no partial changes on invalid bindings', async () => {
  const d = directory()
  const alice = await json(await d.member('alice'))
  await d.group('unit', 'one')
  await d.group('unit', 'two')
  await d.group('unit', 'foreign', {}, 'beta')
  await d.group('unit', 'external', { affiliation: 'external' })
  await db.batch([
    db.prepare(
      "INSERT INTO groups (id, slug, name, affiliation, created_at) VALUES ('manual', 'manual', 'Manual', 'internal', 1)",
    ),
    db
      .prepare("INSERT INTO group_members (group_id, member_id, added_at) VALUES ('manual', ?, 1)")
      .bind(alice.memberId),
    db
      .prepare(
        "INSERT INTO group_members (group_id, member_id, added_at) SELECT group_id, ?, 1 FROM group_bindings WHERE source_id = 'beta'",
      )
      .bind(alice.memberId),
  ])
  expect(await json(await d.put('/members/alice/groups', { groups: [one, one] }))).toMatchObject({
    added: 1,
    total: 1,
  })
  const bad = await d.put('/members/alice/groups', {
    groups: [
      two,
      { externalType: 'unit', externalId: 'foreign' },
      { externalType: 'unit', externalId: 'missing' },
    ],
  })
  expect(bad.status).toBe(422)
  const error = await json(bad)
  expect(error.error.code).toBe('unprocessable')
  expect(error.error.message).toContain('foreign')
  expect(error.error.message).toContain('missing')
  const mismatch = await d.put('/members/alice/groups', {
    groups: [two, { externalType: 'unit', externalId: 'external' }],
  })
  expect(mismatch.status).toBe(409)
  expect(await json(mismatch)).toMatchObject({ error: { code: 'affiliation_mismatch' } })
  await d.group('unit', 'two', { status: 'archived' })
  const archived = await d.put('/members/alice/groups', { groups: [two] })
  expect(archived.status).toBe(409)
  expect(await json(archived)).toMatchObject({ error: { code: 'group_archived' } })
  expect(await json(await d.request('/groups/unit/one/members'))).toMatchObject({ subjects: ['alice'] })
  expect(await json(await d.put('/members/alice/groups', { groups: [] }))).toMatchObject({
    removed: 1,
    total: 0,
  })
  const remaining = await db
    .prepare('SELECT group_id FROM group_members WHERE member_id = ? ORDER BY group_id')
    .bind(alice.memberId)
    .all<{ group_id: string }>()
  expect(remaining.results).toHaveLength(2)
  expect(remaining.results.map((row) => row.group_id)).toContain('manual')
})
