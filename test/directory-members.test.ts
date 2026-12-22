import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { upsertDirectoryMember } from '../src/core/directory-members'
import { setupStorage } from './http'
import { localRuntime } from './local-runtime'

setupStorage()
const { DB: db } = env as typeof env & { DB: D1Database }
const active = { name: 'Example Person', affiliation: 'internal', status: 'active' } as const
const put = (provider: string, subject: string) =>
  upsertDirectoryMember(localRuntime(db), provider, subject, active, 100)

it('isolates provider identities and rejects retired subjects', async () => {
  const first = await upsertDirectoryMember(
    localRuntime(db),
    'one',
    'subject',
    { ...active, email: 'same@example.test' },
    100,
  )
  const second = await upsertDirectoryMember(
    localRuntime(db),
    'two',
    'subject',
    { ...active, email: 'same@example.test' },
    100,
  )
  expect(first).toMatchObject({ created: true, role: 'member' })
  expect(second).toMatchObject({ created: true, role: 'member' })
  if (!('memberId' in first) || !first.memberId || !('memberId' in second)) throw new Error('missing member')
  expect(first.memberId).not.toBe(second.memberId)
  await db
    .prepare(`INSERT INTO identity_cutovers
    (source_provider, source_subject, target_provider, target_subject, member_id, approval_ref)
    VALUES ('one', 'subject', 'three', 'new', ?, 'approved')`)
    .bind(first.memberId)
    .run()
  expect(await put('one', 'subject')).toEqual({ error: 'identity_retired' })
  expect(await put('two', 'subject')).toMatchObject({ memberId: second.memberId, created: false })
})

it('refuses admin input and restores a removed admin only as a member', async () => {
  expect(
    await upsertDirectoryMember(localRuntime(db), 'one', 'x', { ...active, role: 'admin' }, 100),
  ).toEqual({
    error: 'admin_not_allowed',
  })
  const member = await put('one', 'x')
  if (!('memberId' in member) || !member.memberId) throw new Error('missing member')
  await db
    .prepare("UPDATE members SET role = 'admin', status = 'removed' WHERE id = ?")
    .bind(member.memberId)
    .run()
  for (const status of ['active', 'removed'] as const) {
    expect(
      await upsertDirectoryMember(
        localRuntime(db),
        'one',
        'x',
        { ...active, affiliation: 'external', status },
        101,
      ),
    ).toEqual({ error: 'admin_cannot_be_external' })
  }
  expect(await put('one', 'x')).toMatchObject({ role: 'member', status: 'active' })
  expect(await db.prepare('SELECT role FROM members WHERE id = ?').bind(member.memberId).first('role')).toBe(
    'publisher',
  )
})

it('protects the last admin and revokes credentials when external affiliation is rejected', async () => {
  const member = await put('one', 'admin')
  if (!('memberId' in member) || !member.memberId) throw new Error('missing member')
  await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(member.memberId).run()
  expect(
    await upsertDirectoryMember(localRuntime(db), 'one', 'admin', { ...active, status: 'removed' }, 101),
  ).toEqual({
    error: 'last_admin_protected',
  })
  const before = await db
    .prepare('SELECT generation FROM members WHERE id = ?')
    .bind(member.memberId)
    .first<number>('generation')
  expect(
    await upsertDirectoryMember(
      localRuntime(db),
      'one',
      'admin',
      { ...active, affiliation: 'external' },
      102,
    ),
  ).toEqual({ error: 'admin_cannot_be_external' })
  const after = await db
    .prepare('SELECT generation FROM members WHERE id = ?')
    .bind(member.memberId)
    .first<number>('generation')
  expect(after).toBeGreaterThan(before as number)
})

it('removes a group manager and revokes their unused group-manager invitation', async () => {
  const member = await put('one', 'manager')
  if (!('memberId' in member) || !member.memberId) throw new Error('missing member')
  await db.batch([
    db
      .prepare(
        "INSERT INTO groups (id, slug, name, affiliation, created_by, created_at) VALUES ('g', 'group', 'Group', 'internal', ?, 1)",
      )
      .bind(member.memberId),
    db
      .prepare("INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES ('g', ?, ?, 1)")
      .bind(member.memberId, member.memberId),
    db
      .prepare(
        "INSERT INTO invites (token_hash, role, created_by, created_at, expires_at, group_manager) VALUES ('invite', 'viewer', ?, 1, 999, 1)",
      )
      .bind(member.memberId),
    db.prepare("INSERT INTO invite_groups (invite_hash, group_id) VALUES ('invite', 'g')"),
  ])
  expect(
    await upsertDirectoryMember(localRuntime(db), 'one', 'manager', { ...active, status: 'removed' }, 101),
  ).toMatchObject({ status: 'removed' })
  expect(await db.prepare('SELECT count(*) AS n FROM invites').first('n')).toBe(0)
  expect(await db.prepare('SELECT count(*) AS n FROM group_managers').first('n')).toBe(0)
  expect(
    await db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'invite.revoke'").first('n'),
  ).toBe(1)
})

it('removes a non-last admin and revokes groups, managers and unused invites', async () => {
  const member = await put('one', 'admin')
  if (!('memberId' in member) || !member.memberId) throw new Error('missing member')
  await db.batch([
    db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(member.memberId),
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, affiliation, created_at) VALUES ('other', 'human', 'Other', 'admin', 'active', 'internal', 1)",
    ),
    db
      .prepare(
        "INSERT INTO groups (id, slug, name, affiliation, created_by, created_at) VALUES ('g', 'group', 'Group', 'internal', ?, 1)",
      )
      .bind(member.memberId),
    db
      .prepare("INSERT INTO group_members (group_id, member_id, added_at) VALUES ('g', ?, 1)")
      .bind(member.memberId),
    db
      .prepare("INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES ('g', ?, ?, 1)")
      .bind(member.memberId, member.memberId),
    db
      .prepare(
        "INSERT INTO invites (token_hash, role, created_by, created_at, expires_at) VALUES ('invite', 'viewer', ?, 1, 999)",
      )
      .bind(member.memberId),
  ])
  expect(
    await upsertDirectoryMember(localRuntime(db), 'one', 'admin', { ...active, status: 'removed' }, 101),
  ).toMatchObject({ status: 'removed', role: 'admin' })
  expect(await db.prepare('SELECT count(*) AS n FROM group_members').first('n')).toBe(0)
  expect(await db.prepare('SELECT count(*) AS n FROM group_managers').first('n')).toBe(0)
  expect(await db.prepare('SELECT count(*) AS n FROM invites').first('n')).toBe(0)
})
