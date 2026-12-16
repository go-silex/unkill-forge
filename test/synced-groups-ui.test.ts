import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { instanceConfiguration } from '../src/config'
import { linkGroup, rekeyGroup, unlinkGroup } from '../src/core/group-bindings'
import { changeGroup } from '../src/core/groups-changes'
import { createInvite } from '../src/core/invites'
import { addMember, createGroup, groupChange, groupFixture, groupsPath, page } from './groups-helpers'
import { configuredEnv, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const db = (env as typeof env & { DB: D1Database }).DB
const source = { source: 'team', externalType: 'unit', externalId: 'unit-1' }
const providers =
  instanceConfiguration(
    configuredEnv({
      AUTH_PROVIDERS: JSON.stringify([
        {
          id: 'team',
          type: 'oidc',
          label: 'Team',
          issuer: 'https://idp.example',
          clientId: 'test',
          directorySync: true,
        },
      ]),
      DIRECTORY_TEAM_TOKEN: 'a'.repeat(32),
    }),
  )?.default.providers ?? []

async function adminId() {
  const row = await db.prepare("SELECT id FROM members WHERE role = 'admin'").first<{ id: string }>()
  if (!row) throw new Error('Missing admin')
  return row.id
}

it('links and unlinks atomically, removing manual authority and protecting stale forms', async () => {
  const fixture = await groupFixture()
  const actor = await adminId()
  const member = await addMember(fixture, 'binding-member')
  const group = await createGroup(fixture.owner, 'binding-team', 'Binding team')
  const key = { id: group.groupId, slug: 'binding-team' }
  await db
    .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    VALUES ('binding-artefact', 'binding-artefact', 'Binding artefact', 'private', 0, ?, 0, 0)`)
    .bind(actor)
    .run()
  await db
    .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
    VALUES ('binding-artefact', ?, 'reader', ?, 0)`)
    .bind(key.id, actor)
    .run()
  await groupChange(fixture.owner, group, 'add-member', { memberId: member.id })
  await groupChange(fixture.owner, group, 'add-manager', { memberId: member.id })
  expect(await createInvite(db, actor, 'member', 'external', 100, [key.id])).toBeTruthy()
  expect(await linkGroup(db, member.id, key, source, providers, 101)).toBe(false)
  expect(await linkGroup(db, actor, { ...key, slug: 'stale' }, source, providers, 101)).toBe(false)
  expect(await linkGroup(db, actor, key, source, [], 101)).toBe(false)
  expect(await linkGroup(db, actor, key, source, providers, 101)).toBe(true)
  const other = await createGroup(fixture.owner, 'other-team', 'Other team')
  expect(await linkGroup(db, actor, { id: other.groupId, slug: 'other-team' }, source, providers, 101)).toBe(
    false,
  )
  expect(
    await db
      .prepare('SELECT count(*) AS n FROM group_members WHERE group_id = ?')
      .bind(key.id)
      .first<number>('n'),
  ).toBe(0)
  expect(
    await db
      .prepare('SELECT count(*) AS n FROM group_managers WHERE group_id = ?')
      .bind(key.id)
      .first<number>('n'),
  ).toBe(0)
  expect(
    await db
      .prepare('SELECT count(*) AS n FROM invite_groups WHERE group_id = ?')
      .bind(key.id)
      .first<number>('n'),
  ).toBe(0)
  expect(await db.prepare('SELECT provider FROM groups WHERE id = ?').bind(key.id).first('provider')).toBe(
    'team',
  )
  expect(await changeGroup(db, actor, key, { action: 'delete' }, 102)).toBe(false)
  expect(await rekeyGroup(db, actor, key, 'binding-renamed', 103)).toBe(true)
  expect(await unlinkGroup(db, actor, key, 104)).toBe(false)
  const renamed = { ...key, slug: 'binding-renamed' }
  await db
    .prepare('INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES (?, ?, ?, 103)')
    .bind(key.id, member.id, actor)
    .run()
  expect(await unlinkGroup(db, actor, renamed, 104)).toBe(true)
  expect(
    await db.prepare('SELECT group_id FROM group_members WHERE group_id = ?').bind(key.id).first(),
  ).toBeNull()
  expect(
    await db.prepare('SELECT access FROM artefact_grants WHERE group_id = ?').bind(key.id).first('access'),
  ).toBe('reader')
  expect(
    await db.prepare('SELECT provider FROM groups WHERE id = ?').bind(key.id).first('provider'),
  ).toBeNull()
  expect(
    await db.prepare('SELECT group_id FROM group_bindings WHERE group_id = ?').bind(key.id).first(),
  ).toBeNull()
})

it('keeps legacy provider groups read-only and disallows obsolete source creation', async () => {
  const fixture = await groupFixture()
  const group = await createGroup(fixture.owner, 'legacy-team', 'Legacy team')
  await db.prepare("UPDATE groups SET provider = 'team' WHERE id = ?").bind(group.groupId).run()
  const html = await page(fixture.owner, group.path)
  expect(html).toContain('Membership is synced from the provider and cannot be edited here.')
  expect(html).not.toMatch(
    /value="(?:rename|delete|add-member|remove-member|add-manager|remove-manager|create-invite)"/,
  )
  for (const action of ['delete', 'rename', 'create-invite']) {
    expect(
      (
        await fixture.owner.post(group.path, {
          action,
          groupId: group.groupId,
          ...(action === 'rename' ? { name: 'Changed' } : {}),
        })
      ).status,
    ).toBe(403)
  }
  expect(
    (
      await fixture.owner.post(groupsPath, {
        action: 'create',
        slug: 'bad',
        name: 'Bad',
        affiliation: 'internal',
        provider: 'team',
      })
    ).status,
  ).toBe(400)
  expect(await unlinkGroup(db, await adminId(), { id: group.groupId, slug: 'legacy-team' }, 100)).toBe(true)
})

it('rejects membership and invitations for an archived manual group', async () => {
  const fixture = await groupFixture()
  const actor = await adminId()
  const member = await addMember(fixture, 'archived-member')
  const group = await createGroup(fixture.owner, 'archived-team', 'Archived team')
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(group.groupId).run()
  const key = { id: group.groupId, slug: 'archived-team' }
  expect(await changeGroup(db, actor, key, { action: 'add-member', memberId: member.id }, 100)).toBe(false)
  expect(await createInvite(db, actor, 'member', 'external', 100, [key.id])).toBeNull()
  const html = await page(fixture.owner, group.path)
  expect(html).not.toContain('value="add-member"')
  expect(html).not.toContain('value="create-invite"')
})

it('hides and rejects manual creation when disabled', async () => {
  const { owner } = await groupFixture({ ALLOW_MANUAL_GROUPS: 'false' })
  expect(await page(owner, groupsPath)).not.toContain('value="create"')
  expect(
    (
      await owner.post(groupsPath, {
        action: 'create',
        slug: 'blocked',
        name: 'Blocked',
        affiliation: 'internal',
      })
    ).status,
  ).toBe(403)
})
