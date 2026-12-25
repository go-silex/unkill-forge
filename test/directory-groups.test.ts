import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import {
  replaceDirectoryGroupMembers,
  replaceDirectoryMemberGroups,
} from '../src/core/directory-group-memberships'
import { upsertDirectoryGroup } from '../src/core/directory-groups'
import { upsertDirectoryMember } from '../src/core/directory-members'
import { setupStorage } from './http'
import { localRuntime } from './local-runtime'

setupStorage()
const { DB: db } = env as typeof env & { DB: D1Database }
const key = (source: string, externalId: string) => ({ source, externalType: 'unit', externalId })
const input = { name: 'Research & Development', kind: 'unit', affiliation: 'internal' as const }
const now = 1000

async function member(source: string, subject: string, affiliation: 'internal' | 'external' = 'internal') {
  const result = await upsertDirectoryMember(
    localRuntime(db),
    source,
    subject,
    { name: subject, affiliation, status: 'active' },
    now,
  )
  if (!('memberId' in result) || result.memberId === null) throw new Error('Expected a provisioned member')
  return result.memberId
}

it('creates stable distinct slugs, rejects affiliation changes, and archives and reactivates the same binding', async () => {
  expect(
    await upsertDirectoryGroup(
      localRuntime(db),
      key('team', 'missing'),
      { ...input, status: 'archived' },
      now,
    ),
  ).toEqual({ ok: true, archived: true, created: false })
  const first = await upsertDirectoryGroup(localRuntime(db), key('team', 'one'), input, now)
  const second = await upsertDirectoryGroup(localRuntime(db), key('other', 'one'), input, now)
  expect(first).toMatchObject({ ok: true, group: { slug: 'unit-research-development', created: true } })
  expect(second).toMatchObject({ ok: true, group: { slug: 'unit-research-development-2', created: true } })
  expect(
    await upsertDirectoryGroup(
      localRuntime(db),
      key('team', 'one'),
      { ...input, affiliation: 'external' },
      now + 1,
    ),
  ).toEqual({ ok: false, error: 'affiliation_immutable' })
  const id = await member('team', 'alice')
  expect(
    await replaceDirectoryGroupMembers(localRuntime(db), key('team', 'one'), ['alice'], now),
  ).toMatchObject({
    ok: true,
    added: 1,
  })
  const archived = await upsertDirectoryGroup(
    localRuntime(db),
    key('team', 'one'),
    { ...input, status: 'archived' },
    now + 2,
  )
  expect(archived).toMatchObject({ ok: true, group: { status: 'archived', created: false } })
  expect(await db.prepare('SELECT 1 FROM group_members WHERE member_id = ?').bind(id).first()).toBeNull()
  const active = await upsertDirectoryGroup(
    localRuntime(db),
    key('team', 'one'),
    { ...input, name: 'New name', slugHint: 'ignored' },
    now + 3,
  )
  expect(active).toMatchObject({
    ok: true,
    group: { slug: 'unit-research-development', name: 'New name', status: 'active', created: false },
  })
})

it('replaces group members atomically and rejects unknown, other-provider and mismatched identities', async () => {
  await upsertDirectoryGroup(localRuntime(db), key('team', 'one'), input, now)
  await member('team', 'alice')
  await member('team', 'bob')
  await member('team', 'external', 'external')
  await member('other', 'outsider')
  expect(
    await replaceDirectoryGroupMembers(localRuntime(db), key('team', 'one'), ['alice', 'alice'], now),
  ).toMatchObject({
    ok: true,
    added: 1,
    removed: 0,
    total: 1,
  })
  expect(
    await replaceDirectoryGroupMembers(localRuntime(db), key('team', 'one'), ['bob', 'outsider'], now),
  ).toMatchObject({
    ok: false,
    error: 'unprocessable',
    invalid: ['outsider'],
  })
  expect(
    await replaceDirectoryGroupMembers(localRuntime(db), key('team', 'one'), ['bob', 'external'], now),
  ).toMatchObject({
    ok: false,
    error: 'affiliation_mismatch',
    invalid: ['external'],
  })
  expect(
    await replaceDirectoryGroupMembers(localRuntime(db), key('team', 'one'), ['bob'], now),
  ).toMatchObject({
    ok: true,
    added: 1,
    removed: 1,
    total: 1,
  })
})

it('replaces only the member’s source-bound groups and rejects foreign and archived bindings', async () => {
  const id = await member('team', 'alice')
  await upsertDirectoryGroup(localRuntime(db), key('team', 'one'), input, now)
  await upsertDirectoryGroup(localRuntime(db), key('team', 'two'), input, now)
  await upsertDirectoryGroup(localRuntime(db), key('other', 'foreign'), input, now)
  await db.batch([
    db
      .prepare(
        `INSERT INTO groups (id, slug, name, affiliation, created_at) VALUES ('manual', 'manual', 'Manual', 'internal', ?)`,
      )
      .bind(now),
    db
      .prepare(`INSERT INTO group_members (group_id, member_id, added_at) VALUES ('manual', ?, ?)`)
      .bind(id, now),
    db
      .prepare(`INSERT INTO group_members (group_id, member_id, added_at)
      SELECT group_id, ?, ? FROM group_bindings WHERE source_id = 'other'`)
      .bind(id, now),
  ])
  const one = { externalType: 'unit', externalId: 'one' }
  const two = { externalType: 'unit', externalId: 'two' }
  expect(
    await replaceDirectoryMemberGroups(localRuntime(db), 'team', 'alice', [one, one], now),
  ).toMatchObject({
    ok: true,
    added: 1,
    total: 1,
  })
  expect(
    await replaceDirectoryMemberGroups(
      localRuntime(db),
      'team',
      'alice',
      [two, { externalType: 'unit', externalId: 'foreign' }],
      now,
    ),
  ).toMatchObject({ ok: false, error: 'unprocessable' })
  await upsertDirectoryGroup(localRuntime(db), key('team', 'two'), { ...input, status: 'archived' }, now)
  expect(await replaceDirectoryMemberGroups(localRuntime(db), 'team', 'alice', [two], now)).toMatchObject({
    ok: false,
    error: 'group_archived',
  })
  expect(await replaceDirectoryMemberGroups(localRuntime(db), 'team', 'alice', [], now)).toMatchObject({
    ok: true,
    removed: 1,
  })
  const remaining = await db
    .prepare('SELECT count(*) AS n FROM group_members WHERE member_id = ?')
    .bind(id)
    .first<number>('n')
  expect(remaining).toBe(2)
})
