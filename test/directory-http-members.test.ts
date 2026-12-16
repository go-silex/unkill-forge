import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, oauthAccess } from './audience-fixtures'
import { directory } from './directory-http'
import { mcpCall, navigation, setupStorage, whoami } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }

it('preprovisions identities without linking equal emails, and handles absent removals idempotently', async () => {
  const { member } = directory()
  const absent = await member('absent', { status: 'removed' })
  expect(absent.status).toBe(200)
  expect(await absent.json()).toMatchObject({
    subject: 'absent',
    status: 'removed',
    created: false,
    memberId: null,
  })
  expect(await db.prepare("SELECT count(*) AS n FROM identities WHERE subject = 'absent'").first('n')).toBe(0)
  const first = await member('same', { email: 'shared@example.test' })
  const second = await member('same', { email: 'shared@example.test' }, 'beta')
  expect(first.status).toBe(201)
  expect(second.status).toBe(201)
  const a = await first.json<{ memberId: string }>()
  const b = await second.json<{ memberId: string }>()
  expect(a.memberId).not.toBe(b.memberId)
  expect(
    await db
      .prepare("SELECT last_login_at FROM identities WHERE provider = 'alpha' AND subject = 'same'")
      .first('last_login_at'),
  ).toBe(0)
  expect(
    await db.prepare('SELECT kind, role, created_by FROM members WHERE id = ?').bind(a.memberId).first(),
  ).toMatchObject({ kind: 'human', role: 'publisher', created_by: null })
  const repeat = await member('same', { email: 'shared@example.test' })
  expect(repeat.status).toBe(200)
  expect(await repeat.json()).toMatchObject({ memberId: a.memberId, created: false, role: 'member' })
})

it('cleans memberships on affiliation changes and does not restore them on removal and reactivation', async () => {
  const { member, group, put } = directory()
  const created = await member('person')
  const { memberId } = await created.json<{ memberId: string }>()
  expect((await group('unit', 'one')).status).toBe(201)
  expect((await put('/groups/unit/one/members', { subjects: ['person'] })).status).toBe(200)
  expect(
    await db.prepare('SELECT count(*) AS n FROM group_members WHERE member_id = ?').bind(memberId).first('n'),
  ).toBe(1)
  const changed = await member('person', { affiliation: 'external' })
  expect(changed.status).toBe(200)
  expect(await changed.json()).toMatchObject({ memberId, affiliation: 'external', role: 'member' })
  expect(
    await db.prepare('SELECT count(*) AS n FROM group_members WHERE member_id = ?').bind(memberId).first('n'),
  ).toBe(0)
  expect(await db.prepare('SELECT role FROM members WHERE id = ?').bind(memberId).first('role')).toBe(
    'viewer',
  )
  for (let i = 0; i < 2; i++) {
    const removed = await member('person', { affiliation: 'external', status: 'removed' })
    expect(removed.status).toBe(200)
    expect(await removed.json()).toMatchObject({ memberId, status: 'removed', created: false })
  }
  for (let i = 0; i < 2; i++) {
    const active = await member('person', { affiliation: 'internal' })
    expect(active.status).toBe(200)
    expect(await active.json()).toMatchObject({ memberId, status: 'active', role: 'member', created: false })
  }
  expect(
    await db.prepare('SELECT count(*) AS n FROM group_members WHERE member_id = ?').bind(memberId).first('n'),
  ).toBe(0)
  const audit = await db
    .prepare(
      "SELECT action, member_id, detail_json FROM audit_log WHERE action IN ('member.directory.create', 'member.directory', 'member.remove') ORDER BY rowid",
    )
    .all<{ action: string; member_id: string | null; detail_json: string }>()
  expect(audit.results.map((entry) => entry.action)).toEqual([
    'member.directory.create',
    'member.directory',
    'member.remove',
    'member.directory',
  ])
  for (const entry of audit.results) {
    expect(entry.member_id).toBeNull()
    expect(JSON.parse(entry.detail_json)).toMatchObject({ id: memberId, source: 'alpha', subject: 'person' })
  }
})

it('attributes trigger cleanup to the directory only for its member mutation', async () => {
  const { member, group, put } = directory()
  const directoryMember = await member('manager', {}, 'beta')
  const manualMember = await member('manual', {}, 'beta')
  const { memberId } = await directoryMember.json<{ memberId: string }>()
  const { memberId: manualId } = await manualMember.json<{ memberId: string }>()
  expect((await group('unit', 'audit', {}, 'beta')).status).toBe(201)
  expect((await put('/groups/unit/audit/members', { subjects: ['manager', 'manual'] }, 'beta')).status).toBe(
    200,
  )
  const groupId = await db
    .prepare("SELECT group_id FROM group_bindings WHERE source_id = 'beta' AND external_id = 'audit'")
    .first<string>('group_id')
  expect(groupId).toBeTruthy()
  for (const [id, invite] of [
    [memberId, 'directory-invite'],
    [manualId, 'manual-invite'],
  ]) {
    await db.batch([
      db
        .prepare('INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES (?, ?, ?, 1)')
        .bind(groupId, id, id),
      db
        .prepare(
          "INSERT INTO invites (token_hash, role, created_by, created_at, expires_at, group_manager) VALUES (?, 'viewer', ?, 1, 999, 1)",
        )
        .bind(invite, id),
      db.prepare('INSERT INTO invite_groups (invite_hash, group_id) VALUES (?, ?)').bind(invite, groupId),
    ])
  }
  expect((await member('manager', { status: 'removed' }, 'beta')).status).toBe(200)
  expect(await db.prepare('SELECT count(*) AS n FROM directory_member_mutation').first('n')).toBe(0)
  await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(manualId).run()

  const entries = await db
    .prepare(`SELECT action, member_id, detail_json FROM audit_log
    WHERE action IN ('invite.revoke', 'group.manager.remove', 'group.member.remove') ORDER BY rowid`)
    .all<{ action: string; member_id: string | null; detail_json: string }>()
  const cleanup = entries.results.map((entry) => ({
    action: entry.action,
    actor: entry.member_id,
    detail: JSON.parse(entry.detail_json) as Record<string, unknown>,
  }))
  for (const [id, invite, source] of [
    [memberId, 'directory-invite', 'beta'],
    [manualId, 'manual-invite', undefined],
  ]) {
    const relevant = cleanup.filter((entry) => entry.detail.memberId === id || entry.detail.id === invite)
    expect(relevant.map((entry) => entry.action)).toEqual([
      'invite.revoke',
      'group.manager.remove',
      'group.member.remove',
    ])
    for (const entry of relevant) {
      expect(entry.actor).toBeNull()
      expect(entry.detail.source).toBe(source)
      if (entry.action !== 'invite.revoke') expect(entry.detail.memberId).toBe(id)
    }
  }
  expect(
    await db.prepare('SELECT count(*) AS n FROM group_members WHERE group_id = ?').bind(groupId).first('n'),
  ).toBe(0)
  expect(
    await db.prepare('SELECT count(*) AS n FROM group_managers WHERE group_id = ?').bind(groupId).first('n'),
  ).toBe(0)
  expect(
    await db
      .prepare("SELECT count(*) AS n FROM invites WHERE token_hash IN ('directory-invite', 'manual-invite')")
      .first('n'),
  ).toBe(0)
})

it('revokes an existing browser session, OAuth grant, PAT and group membership on the next request', async () => {
  const { member, group, put, send } = directory()
  expect((await member('person')).status).toBe(201)
  expect((await group('unit', 'one')).status).toBe(201)
  expect((await put('/groups/unit/one/members', { subjects: ['person'] })).status).toBe(200)
  const browser = await mockProvider().signedIn(send, 'person', undefined, 'alpha')
  expect((await browser.request('/artefacts', { headers: navigation })).status).toBe(200)
  const pat = await apiAccess(browser)
  const oauth = await oauthAccess(send, browser)
  expect((await whoami(send, pat)).name).toBe('person')
  expect((await whoami(send, oauth)).name).toBe('person')
  const removed = await member('person', { status: 'removed' })
  expect(removed.status).toBe(200)
  expect((await browser.request('/artefacts', { headers: navigation })).status).not.toBe(200)
  expect((await mcpCall(send, pat)).status).toBe(401)
  expect((await mcpCall(send, oauth)).status).toBe(401)
  expect(await db.prepare('SELECT count(*) AS n FROM group_members').first('n')).toBe(0)
  expect((await member('person')).status).toBe(200)
  expect((await browser.request('/artefacts', { headers: navigation })).status).not.toBe(200)
  expect((await mcpCall(send, pat)).status).toBe(401)
  expect((await mcpCall(send, oauth)).status).toBe(401)
})

it('rejects admin role requests, preserves admins and protects the last admin atomically', async () => {
  const { member } = directory()
  for (const subject of ['new-admin', 'existing']) {
    if (subject === 'existing') expect((await member(subject)).status).toBe(201)
    const denied = await member(subject, { role: 'admin' })
    expect(denied.status).toBe(409)
    expect(await denied.json()).toEqual({ error: { code: 'admin_not_allowed', message: expect.any(String) } })
  }
  const legacy = await member('existing', { role: 'member' })
  expect(legacy.status).toBe(200)
  const { memberId } = await legacy.json<{ memberId: string }>()
  await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(memberId).run()
  const before = await db.prepare('SELECT * FROM members WHERE id = ?').bind(memberId).first()
  const queries = [
    'SELECT * FROM sessions ORDER BY rowid',
    'SELECT * FROM api_tokens ORDER BY rowid',
    'SELECT * FROM oauth_grant_revocations ORDER BY rowid',
    'SELECT * FROM group_members ORDER BY rowid',
    'SELECT * FROM group_managers ORDER BY rowid',
    'SELECT * FROM invites ORDER BY rowid',
    'SELECT * FROM audit_log ORDER BY rowid',
  ]
  const snapshot = await Promise.all(queries.map((query) => db.prepare(query).all()))
  const denied = await member('existing', { status: 'removed', name: 'Changed' })
  expect(denied.status).toBe(409)
  expect(await denied.json()).toEqual({
    error: { code: 'last_admin_protected', message: expect.any(String) },
  })
  expect(await db.prepare('SELECT * FROM members WHERE id = ?').bind(memberId).first()).toEqual(before)
  const after = await Promise.all(queries.map((query) => db.prepare(query).all()))
  expect(after.map((result) => result.results)).toEqual(snapshot.map((result) => result.results))
  const external = await member('existing', { affiliation: 'external' })
  expect(external.status).toBe(409)
  expect(await external.json()).toEqual({
    error: { code: 'admin_cannot_be_external', message: expect.any(String) },
  })
  const revoke = await db
    .prepare("SELECT member_id, detail_json FROM audit_log WHERE action = 'identity.revoke'")
    .first<{ member_id: string | null; detail_json: string }>()
  if (!revoke) throw new Error('Missing credential revocation audit event')
  expect(revoke.member_id).toBeNull()
  expect(JSON.parse(revoke.detail_json)).toEqual({
    id: memberId,
    provider: 'alpha',
    by: 'external-admin',
    source: 'alpha',
  })
  expect(
    await db.prepare('SELECT role, affiliation, status FROM members WHERE id = ?').bind(memberId).first(),
  ).toMatchObject({ role: 'admin', affiliation: 'internal', status: 'active' })
})

it('does not count an active Admin robot as a replacement for the last human Admin', async () => {
  const { member } = directory()
  const created = await member('last-human-admin')
  expect(created.status).toBe(201)
  const { memberId } = await created.json<{ memberId: string }>()
  await db.batch([
    db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(memberId),
    db.prepare(
      `INSERT INTO members (id, kind, name, role, status, affiliation, created_at)
      VALUES ('robot-admin', 'bot', 'Robot', 'admin', 'active', 'internal', 1)`,
    ),
  ])

  const denied = await member('last-human-admin', { status: 'removed' })
  expect(denied.status).toBe(409)
  expect(await denied.json()).toMatchObject({ error: { code: 'last_admin_protected' } })
  expect(await db.prepare('SELECT role, status FROM members WHERE id = ?').bind(memberId).first()).toEqual({
    role: 'admin',
    status: 'active',
  })
})

it('removes a non-last admin and reinstates them only as a member', async () => {
  const { member } = directory()
  const created = await member('former-admin')
  const { memberId } = await created.json<{ memberId: string }>()
  await db.batch([
    db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(memberId),
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, affiliation, created_at) VALUES ('other-admin', 'human', 'Other', 'admin', 'active', 'internal', 1)",
    ),
  ])
  const removed = await member('former-admin', { status: 'removed' })
  expect(removed.status).toBe(200)
  expect(await removed.json()).toMatchObject({ memberId, status: 'removed' })
  const restored = await member('former-admin')
  expect(restored.status).toBe(200)
  expect(await restored.json()).toMatchObject({ memberId, status: 'active', role: 'member' })
  expect(await db.prepare('SELECT role FROM members WHERE id = ?').bind(memberId).first('role')).toBe(
    'publisher',
  )
})
