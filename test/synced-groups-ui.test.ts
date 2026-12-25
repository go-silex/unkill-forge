import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { instanceConfiguration } from '../src/config'
import { linkGroup, rekeyGroup, unlinkGroup } from '../src/core/group-bindings'
import { changeGroup } from '../src/core/groups-changes'
import { createInvite } from '../src/core/invites'
import { addMember, createGroup, groupChange, groupFixture, groupsPath, page } from './groups-helpers'
import { configuredEnv, formValue, location, provider, read, setupStorage } from './http'
import { localRuntime } from './local-runtime'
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

function snapshotValue(html: string) {
  const entities: Record<string, string> = { quot: '"', '#39': "'", '#x27': "'", lt: '<', gt: '>', amp: '&' }
  return formValue(html, 'bindingSnapshot').replace(
    /&(quot|#39|#x27|lt|gt|amp);/gi,
    (_, key: string) => entities[key.toLowerCase()],
  )
}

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
  expect(await createInvite(localRuntime(db), actor, 'member', 'external', 100, [key.id])).toBeTruthy()
  expect(await linkGroup(localRuntime(db), member.id, key, source, providers, 101)).toBe(false)
  expect(await linkGroup(localRuntime(db), actor, { ...key, slug: 'stale' }, source, providers, 101)).toBe(
    false,
  )
  expect(await linkGroup(localRuntime(db), actor, key, source, [], 101)).toBe(false)
  expect(await linkGroup(localRuntime(db), actor, key, source, providers, 101)).toBe(true)
  const other = await createGroup(fixture.owner, 'other-team', 'Other team')
  expect(
    await linkGroup(
      localRuntime(db),
      actor,
      { id: other.groupId, slug: 'other-team' },
      source,
      providers,
      101,
    ),
  ).toBe(false)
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
  expect(await changeGroup(localRuntime(db), actor, key, { action: 'delete' }, 102)).toBe(false)
  expect(await rekeyGroup(localRuntime(db), actor, key, 'binding-renamed', 103)).toBe(true)
  expect(await unlinkGroup(localRuntime(db), actor, key, 104)).toBe(false)
  const renamed = { ...key, slug: 'binding-renamed' }
  await db
    .prepare('INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES (?, ?, ?, 103)')
    .bind(key.id, member.id, actor)
    .run()
  expect(await unlinkGroup(localRuntime(db), actor, renamed, 104)).toBe(true)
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
  const snapshot = { groupId: group.groupId, bindingSnapshot: snapshotValue(html) }
  expect(JSON.parse(snapshot.bindingSnapshot).binding).toBeNull()
  expect((await fixture.owner.post(group.path, { ...snapshot, action: 'unlink-directory' })).status).toBe(303)
})

it('rejects membership and invitations for an archived manual group', async () => {
  const fixture = await groupFixture()
  const actor = await adminId()
  const member = await addMember(fixture, 'archived-member')
  const group = await createGroup(fixture.owner, 'archived-team', 'Archived team')
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(group.groupId).run()
  const key = { id: group.groupId, slug: 'archived-team' }
  expect(
    await changeGroup(localRuntime(db), actor, key, { action: 'add-member', memberId: member.id }, 100),
  ).toBe(false)
  expect(await createInvite(localRuntime(db), actor, 'member', 'external', 100, [key.id])).toBeNull()
  const html = await page(fixture.owner, group.path)
  expect(html).not.toContain('value="add-member"')
  expect(html).not.toContain('value="create-invite"')
})

it('manages directory bindings through confirmed forms and rejects stale identities', async () => {
  const fixture = await groupFixture({
    AUTH_PROVIDERS: JSON.stringify([
      { ...provider, hostedDomains: ['example.com'], autoJoin: false, directorySync: true },
    ]),
    DIRECTORY_TEAM_TOKEN: 'a'.repeat(32),
  })
  const group = await createGroup(fixture.owner, 'ui-binding', 'UI binding')
  const other = await createGroup(fixture.owner, 'ui-other', 'UI other')
  const html = await page(fixture.owner, group.path)
  expect(html).toContain('Linking immediately removes members')
  const binding = { ...source, externalId: '😀'.repeat(256) }
  const link = { action: 'link-directory', groupId: group.groupId, bindingVersion: '', ...binding }
  expect(
    (await fixture.owner.post(group.path, link, 'https://manage.forge.example.evil.example')).status,
  ).toBe(403)
  expect((await fixture.owner.post(group.path, { ...link, externalType: 'INVALID' })).status).toBe(400)
  for (const externalId of ['line\nbreak', 'line\rbreak']) {
    expect((await fixture.owner.post(group.path, { ...link, externalId })).status).toBe(400)
  }
  const member = await addMember(fixture, 'linked-member')
  await groupChange(fixture.owner, group, 'add-member', { memberId: member.id })
  for (const externalId of ['.', '..']) {
    expect((await fixture.owner.post(group.path, { ...link, externalId })).status).toBe(400)
    expect(
      await db
        .prepare('SELECT member_id FROM group_members WHERE group_id = ?')
        .bind(group.groupId)
        .first('member_id'),
    ).toBe(member.id)
  }
  expect((await fixture.owner.post(group.path, link)).status).toBe(303)
  expect((await fixture.owner.post(other.path, { ...link, groupId: other.groupId })).status).toBe(409)
  const storedBinding = { ...binding, externalId: `${'😀'.repeat(251)}\n<&"'` }
  await db
    .prepare('UPDATE group_bindings SET external_id = ? WHERE group_id = ?')
    .bind(storedBinding.externalId, group.groupId)
    .run()
  const synced = await page(fixture.owner, group.path)
  expect(JSON.parse(snapshotValue(synced)).binding).toEqual(storedBinding)
  expect(synced).toContain('Last synced')
  expect(synced).not.toContain('value="add-member"')
  const french = await fixture.owner.request(group.path, { headers: { 'Accept-Language': 'fr' } })
  expect(french.status).toBe(200)
  expect(await french.text()).toContain('Dernière synchronisation')
  const snapshot = { groupId: group.groupId, bindingSnapshot: snapshotValue(synced) }
  for (const bindingSnapshot of [
    '{',
    '{}',
    JSON.stringify({ ...JSON.parse(snapshot.bindingSnapshot), extra: true }),
  ]) {
    expect(
      (await fixture.owner.post(group.path, { ...snapshot, bindingSnapshot, action: 'unlink-directory' }))
        .status,
    ).toBe(400)
  }
  expect(
    (await fixture.owner.post(group.path, { ...snapshot, action: 'unlink-directory' }, read)).status,
  ).toBe(403)
  expect(
    (
      await fixture.owner.request(group.path, {
        method: 'POST',
        body: new URLSearchParams({ ...snapshot, action: 'rekey-directory', slug: 'no-origin' }),
      })
    ).status,
  ).toBe(403)
  await db
    .prepare('UPDATE group_bindings SET last_synced_at = last_synced_at + 1 WHERE group_id = ?')
    .bind(group.groupId)
    .run()
  expect(
    (await fixture.owner.post(group.path, { ...snapshot, action: 'rekey-directory', slug: 'ui-other' }))
      .status,
  ).toBe(409)
  expect(
    (await fixture.owner.post(group.path, { ...snapshot, action: 'rekey-directory', slug: 'INVALID' }))
      .status,
  ).toBe(400)
  const renamed = await fixture.owner.post(group.path, {
    ...snapshot,
    action: 'rekey-directory',
    slug: 'ui-renamed',
  })
  expect(renamed.status).toBe(303)
  expect(location(renamed).pathname).toBe('/groups/ui-renamed')
  const path = '/groups/ui-renamed'
  expect((await fixture.owner.post(path, { ...snapshot, action: 'unlink-directory' })).status).toBe(409)
  const renamedSnapshot = { ...snapshot, bindingSnapshot: snapshotValue(await page(fixture.owner, path)) }
  expect((await fixture.owner.post(path, { ...renamedSnapshot, action: 'unlink-directory' })).status).toBe(
    303,
  )
  const unlinked = await page(fixture.owner, path)
  const nextVersion = formValue(unlinked, 'bindingVersion')
  expect((await fixture.owner.post(path, { ...link, bindingVersion: nextVersion })).status).toBe(303)
  expect((await fixture.owner.post(path, { ...renamedSnapshot, action: 'unlink-directory' })).status).toBe(
    409,
  )
  expect(
    (await fixture.owner.post(path, { ...renamedSnapshot, action: 'rekey-directory', slug: 'stale-slug' }))
      .status,
  ).toBe(409)
  expect(
    await db.prepare('SELECT provider FROM groups WHERE id = ?').bind(group.groupId).first('provider'),
  ).toBe('team')
  // Existing bindings with reserved identifiers can still be detached.
  await db
    .prepare("UPDATE group_bindings SET external_id = '..' WHERE group_id = ?")
    .bind(group.groupId)
    .run()
  const current = snapshotValue(await page(fixture.owner, path))
  const removed = await fixture.owner.post(path, {
    groupId: group.groupId,
    bindingSnapshot: current,
    action: 'unlink-directory',
  })
  expect(removed.status).toBe(303)
  expect(
    await db.prepare('SELECT provider FROM groups WHERE id = ?').bind(group.groupId).first('provider'),
  ).toBeNull()
})

it('does not expose binding controls to a group manager', async () => {
  const fixture = await groupFixture({
    AUTH_PROVIDERS: JSON.stringify([
      { ...provider, hostedDomains: ['example.com'], autoJoin: false, directorySync: true },
    ]),
    DIRECTORY_TEAM_TOKEN: 'a'.repeat(32),
  })
  const manager = await addMember(fixture, 'binding-manager')
  const group = await createGroup(fixture.owner, 'managed-binding', 'Managed binding')
  await groupChange(fixture.owner, group, 'add-manager', { memberId: manager.id })
  expect(await page(manager.browser, group.path)).not.toContain('value="link-directory"')
  expect(
    (
      await manager.browser.post(group.path, {
        action: 'link-directory',
        groupId: group.groupId,
        bindingVersion: '',
        ...source,
      })
    ).status,
  ).toBe(403)
})
