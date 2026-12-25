import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { BrowserSession } from '../src/core'
import {
  changeBot,
  changeBotRole,
  changeMember,
  createApiToken,
  createBot,
  revokeApiToken,
} from '../src/core/admin'
import { startIdentitySession } from '../src/core/admission'
import { listEligibleOwners, listInactiveOwners, transferArtefact } from '../src/core/artefact-audience'
import {
  replaceDirectoryGroupMembers,
  replaceDirectoryMemberGroups,
} from '../src/core/directory-group-memberships'
import { upsertDirectoryGroup } from '../src/core/directory-groups'
import { upsertDirectoryMember } from '../src/core/directory-members'
import { linkGroup, rekeyGroup, unlinkGroup } from '../src/core/group-bindings'
import { changeGroup, createGroup } from '../src/core/groups-changes'
import {
  createGroupInvite,
  createInvite,
  createInviteContext,
  revokeGroupInvite,
  revokeInvite,
} from '../src/core/invites'
import { openInvite } from '../src/manage/login'
import { oauthFetch } from '../src/manage/oauth'
import { artefact, db, delegated, grantReference, localGroup, localMember } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  racing,
  runtime,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { formValue, manage, navigation, setupStorage, runtime as standalone } from './http'
import { redirectUri, register, resource } from './oauth-flow'

setupStorage()
setupDelegatedOperations()

const admin = { administration: { global: true, scopes: [] } }
const post = (session: { cookie: string }, path: string, fields: Record<string, string>, target = runtime) =>
  visit(
    session,
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams(fields).toString(),
    },
    target,
  )

const localState = async () =>
  JSON.stringify(
    (
      await db.batch([
        db.prepare('SELECT * FROM members ORDER BY id'),
        db.prepare('SELECT * FROM groups ORDER BY id'),
        db.prepare('SELECT * FROM group_members ORDER BY group_id, member_id'),
        db.prepare('SELECT * FROM api_tokens ORDER BY id'),
        db.prepare('SELECT count(*) FROM audit_log'),
      ])
    ).map(({ results }) => results),
  )

// Makes the signed-in person's local row a full administrator: stale data that decides nothing.
const promoteLocally = (id: string) =>
  db
    .prepare("UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal' WHERE id = ?")
    .bind(id)
    .run()

describe('delegated local administration', () => {
  it('refuses every change in core, whoever calls it', async () => {
    const actor = await localMember('stale-admin', { role: 'admin' })
    await localMember('target')
    await localGroup('team', ['target'])
    const session: BrowserSession = {
      idHash: 'hash',
      member: actor,
      provider: 'team',
      subject: 'stale-admin',
      sid: null,
      generation: 1,
    } as BrowserSession
    const group = { id: 'team', slug: 'team' }
    const key = { source: 'team', externalType: 'unit', externalId: 'one' }
    const snapshot = { provider: null, binding: null, version: 0 }
    const before = await localState()
    const changes: [string, () => unknown][] = [
      ['member', () => changeMember(runtime, actor.id, 'target', 'remove', undefined, 1)],
      ['own admin role', () => changeMember(runtime, actor.id, actor.id, 'role', 'member', 1)],
      ['bot', () => createBot(runtime, actor.id, 'Automation', 1)],
      ['bot role', () => changeBotRole(runtime, session, 'target', 'admin', 1)],
      ['bot removal', () => changeBot(runtime, session, 'target', 'remove', 1)],
      [
        'bot token',
        () => createApiToken(runtime, session, 'target', 'Key', 1, { role: 'member', generation: 1 }),
      ],
      ['bot token end', () => revokeApiToken(runtime, actor.id, 'target', 1)],
      ['invite', () => createInvite(runtime, actor.id, 'member', 'internal', 1, [])],
      ['group invite', () => createGroupInvite(runtime, actor.id, group, 1)],
      ['invite end', () => revokeInvite(runtime, actor.id, 'x', 1)],
      ['group invite end', () => revokeGroupInvite(runtime, actor.id, group, 'x', 1)],
      ['invite context', () => createInviteContext(runtime, 'token', 'id', 'browser')],
      [
        'group',
        () => createGroup(runtime, actor.id, { slug: 'new', name: 'New', affiliation: 'internal' }, 1),
      ],
      ['group change', () => changeGroup(runtime, actor.id, group, { action: 'archive' } as never, 1)],
      ['link', () => linkGroup(runtime, actor.id, group, key, [], 1, snapshot as never)],
      ['unlink', () => unlinkGroup(runtime, actor.id, group, 1, snapshot as never)],
      ['rekey', () => rekeyGroup(runtime, actor.id, group, 'other', 1, snapshot as never)],
      [
        'directory member',
        () => upsertDirectoryMember(runtime, 'team', 'sub', { status: 'active', name: 'Sub' } as never, 1),
      ],
      ['directory group', () => upsertDirectoryGroup(runtime, key, { name: 'One' } as never, 1)],
      ['directory members', () => replaceDirectoryGroupMembers(runtime, key, [], 1)],
      ['directory groups', () => replaceDirectoryMemberGroups(runtime, 'team', 'sub', [], 1)],
      ['ownership', () => transferArtefact(runtime, actor, 'owned', 'target', actor.id, crypto.randomUUID())],
      ['owner candidates', () => listEligibleOwners(runtime, actor, 'owned')],
      ['inactive owners', () => listInactiveOwners(runtime, actor)],
    ]
    for (const [name, change] of changes)
      await expect(Promise.resolve().then(change), name).rejects.toMatchObject({ code: 'forbidden' })
    expect(await localState()).toBe(before)
  })

  it('serves no administration page or saved form to a stale local or a current administrator', async () => {
    const session = await signedIn('chief', 'user-chief')
    await promoteLocally('chief')
    await localMember('target')
    const before = await localState()
    for (const answer of [confirm(), confirm(admin)]) {
      application.answer = answer
      for (const path of ['/admin/members', '/admin/bots', '/admin/owners'])
        expect((await visit(session, path)).status, path).toBe(404)
      const forms: [string, Record<string, string>][] = [
        ['/admin/members', { action: 'remove', id: 'target' }],
        ['/admin/members', { action: 'create-invite', role: 'admin', affiliation: 'internal' }],
        ['/admin/bots', { action: 'create', name: 'Automation' }],
        ['/groups', { name: 'Team', slug: 'team', affiliation: 'internal' }],
        ['/admin/owners', { action: 'transfer' }],
      ]
      for (const [path, fields] of forms) expect((await post(session, path, fields)).status, path).toBe(404)
    }
    expect(await localState()).toBe(before)
  })

  it('only records who signed in, whatever bootstrap, invitation or claim comes with it', async () => {
    const now = Date.now()
    const member = await startIdentitySession(runtime, {
      provider: 'team',
      subject: 'user-new',
      name: 'New',
      email: 'new@forge.example',
      emailVerified: true,
      adminEmails: ['new@forge.example'],
      bootstrapAdmin: true,
      oidc: true,
      workspaceAdmin: { email: 'new@forge.example', hd: 'forge.example' },
      affiliation: 'internal',
      directorySync: false,
      autoJoin: true,
      accessRequests: false,
      inviteHash: 'invite',
      flowGeneration: 0,
      flowCreatedAt: now,
      sid: null,
      authTime: now,
      sessionHash: 'new-session',
      expiresAt: now + 60_000,
      now,
    })
    expect(member).toMatchObject({ role: 'member', status: 'pending' })
    expect(await openInvite(runtime, 'any-token')).toBeNull()
  })
})

describe('delegated trash', () => {
  async function trashed(slug: string, visibility = 'private') {
    const owner = await delegated('user-owner')
    const id = await artefact({ slug, owner: owner.id, visibility })
    await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(Date.now(), id).run()
    return id
  }
  const deletedAt = (id: string) =>
    db.prepare('SELECT deleted_at FROM artefacts WHERE id = ?').bind(id).first<number>('deleted_at')
  const reference = (subject: string) =>
    db.prepare('SELECT id FROM members WHERE delegated_subject = ?').bind(subject).first('id')

  it('belongs to the current global administrator, not to a stale local one', async () => {
    const id = await trashed('binned')
    const session = await signedIn('chief', 'user-chief')
    await promoteLocally('chief')
    const restore = { action: 'restore', slug: 'binned', artefactId: id }
    application.answer = confirm({ administration: { global: false, scopes: ['grp-7'] } })
    expect((await visit(session, '/admin/deleted')).status).toBe(403)
    expect((await post(session, '/admin/deleted', restore)).status).toBe(403)
    expect((await post(session, '/admin/deleted', { action: 'purge', slug: 'binned', id })).status).toBe(403)
    application.answer = () => 'fail'
    expect((await post(session, '/admin/deleted', restore)).status).toBe(503)
    expect(await deletedAt(id)).not.toBeNull()
    expect(await reference('user-chief')).toBeNull()

    // No second local role is needed.
    await db.prepare("UPDATE members SET role = 'viewer', status = 'pending' WHERE id = 'chief'").run()
    application.answer = confirm(admin)
    const html = await (await visit(session, '/admin/deleted')).text()
    expect(html).toContain('binned')
    expect(html).toContain('href="/admin/redirects"')
    for (const path of ['members', 'bots', 'owners']) expect(html).not.toContain(`href="/admin/${path}"`)
    expect((await post(session, '/admin/deleted', restore)).status).toBe(303)
    expect(await deletedAt(id)).toBeNull()

    // Contract version 1 has no deletion date in this form, whichever date is sent.
    const now = Date.now()
    await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(now, id).run()
    for (const date of [now - 1, now]) {
      const dated = { ...restore, deletedAt: String(date) }
      expect((await post(session, '/admin/deleted', dated)).status).toBe(400)
      expect(await deletedAt(id)).toBe(now)
    }

    // A concurrent restore leaves nothing behind.
    await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(Date.now(), id).run()
    const other = await signedIn('deputy', 'user-deputy')
    const raced = racing(() =>
      db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(id).run(),
    )
    expect((await post(other, '/admin/deleted', restore, raced)).status).toBe(303)
    expect(await reference('user-deputy')).toBeNull()
  })

  it('purges a deleted document, and leaves a live one and the actor unrecorded', async () => {
    const live = await artefact({ slug: 'live' })
    const session = await signedIn('chief', 'user-chief')
    application.answer = confirm(admin)
    await post(session, '/admin/deleted', { action: 'purge', slug: 'live', id: live })
    expect(await db.prepare('SELECT 1 FROM artefacts WHERE id = ?').bind(live).first()).not.toBeNull()
    expect(await reference('user-chief')).toBeNull()

    const id = await trashed('gone')
    expect((await post(session, '/admin/deleted', { action: 'purge', slug: 'gone', id })).status).toBe(303)
    const actor = await db
      .prepare("SELECT member_id FROM audit_log WHERE action LIKE 'artefact.purge%'")
      .first<string>('member_id')
    expect(actor).toBe(await reference('user-chief'))
  })

  it('refuses a purge form that shows a former slug, even while that document is being purged', async () => {
    const session = await signedIn('chief', 'user-chief')
    application.answer = confirm(admin)
    // The document came back, took another slug and is being purged again: before and after its removal.
    const id = await trashed('renamed')
    await db.prepare("INSERT INTO artefact_purges (slug, artefact_id) VALUES ('renamed', ?)").bind(id).run()
    const stale = { action: 'purge', slug: 'former', id }
    const written = () =>
      db.prepare('SELECT count(*) AS n FROM audit_log WHERE artefact_id = ?').bind(id).first('n')
    for (const removed of [false, true]) {
      if (removed) await db.prepare('DELETE FROM artefacts WHERE id = ?').bind(id).run()
      expect((await post(session, '/admin/deleted', stale)).status).toBe(303)
      expect(await reference('user-chief')).toBeNull()
      expect(await written()).toBe(0)
      expect(await db.prepare('SELECT slug FROM artefact_purges').first('slug')).toBe('renamed')
    }
    // Each refused request still records its lookup, which names no member.
    expect((await audits()).map(({ member_id }) => member_id)).toEqual([null, null])
    // The form that shows the current slug resumes that purge to its end.
    await post(session, '/admin/deleted', { ...stale, slug: 'renamed' })
    expect(await db.prepare('SELECT count(*) AS n FROM artefact_purges').first('n')).toBe(0)
    expect(await reference('user-chief')).not.toBeNull()
  })

  it('needs the sharing capability to resume an external route when restricted', async () => {
    const restricted = {
      ...runtime,
      config: { ...runtime.config, externalSharing: { restricted: true as const } },
    }
    const id = await trashed('exposed')
    await grantReference(id, 'grp-ext', 'reader', 'external')
    const session = await signedIn('chief', 'user-chief')
    const restore = { action: 'restore', slug: 'exposed', artefactId: id }
    application.answer = confirm(admin)
    await post(session, '/admin/deleted', restore, restricted)
    expect(await deletedAt(id)).not.toBeNull()
    application.answer = confirm({ ...admin, external_sharing: true })
    await post(session, '/admin/deleted', restore, restricted)
    expect(await deletedAt(id)).toBeNull()
  })
})

describe('delegated own credentials', () => {
  it('creates a token on current facts, shows it once, and ends it without the application', async () => {
    const session = await signedIn('holder', 'user-holder')
    application.answer = confirm({ affiliation: 'external' })
    expect((await post(session, '/tokens', { action: 'create', name: 'Assistant' })).status).toBe(403)
    application.answer = confirm()
    const created = await post(session, '/tokens', { action: 'create', name: 'Assistant' })
    expect(created.status).toBe(200)
    expect(await created.text()).toMatch(/fgt_[A-Za-z0-9_-]{43}/)
    expect(await db.prepare('SELECT count(*) AS n FROM ui_flashes').first('n')).toBe(0)
    // The secret of a written token is shown even when the session ends right after it.
    await db.exec(
      "CREATE TRIGGER end_session AFTER INSERT ON audit_log WHEN NEW.action = 'token.create' BEGIN UPDATE sessions SET revoked_at = 1; END",
    )
    const last = await post(session, '/tokens', { action: 'create', name: 'Second' })
    await db.exec('DROP TRIGGER end_session')
    expect(last.status).toBe(200)
    expect(await last.text()).toMatch(/fgt_[A-Za-z0-9_-]{43}/)
    await db.batch([
      db.prepare('UPDATE sessions SET revoked_at = NULL'),
      db.prepare("DELETE FROM api_tokens WHERE name = 'Second'"),
    ])

    application.calls = []
    application.answer = () => 'fail'
    const html = await (await visit(session, '/tokens')).text()
    expect(html).toContain('Assistant')
    expect(html).not.toMatch(/fgt_[A-Za-z0-9_-]{43}/)
    // Without facts, the shell names no role or right.
    expect(html).not.toContain('forge-account__role')
    expect(html).not.toContain('/admin/')
    const id = await db.prepare('SELECT id FROM api_tokens').first<string>('id')
    const other = await signedIn('other', 'user-other')
    await post(other, '/tokens', { action: 'revoke', id: id as string })
    expect(await db.prepare('SELECT revoked_at FROM api_tokens').first('revoked_at')).toBeNull()
    expect((await post(session, '/tokens', { action: 'revoke', id: id as string })).status).toBe(303)
    expect(await db.prepare('SELECT revoked_at FROM api_tokens').first('revoked_at')).not.toBeNull()
    expect(lookups()).toEqual([])
  })

  it('consents to a connection without a lookup or a local role', async () => {
    const session = await signedIn('holder', 'user-holder')
    application.answer = () => 'fail'
    const send = async (path: string | URL, init: RequestInit = {}) => {
      const ctx = createExecutionContext()
      const request = new Request(`${manage}${path}`, {
        ...init,
        headers: { ...navigation, ...session, ...init.headers },
        redirect: 'manual',
      })
      const response = await oauthFetch(request, runtime, ctx)
      await waitOnExecutionContext(ctx)
      return response
    }
    const registered = await register(standalone({ ALLOW_DCR: 'true' }))
    const { client_id } = await registered.json<{ client_id: string }>()
    const query = new URLSearchParams({
      client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: 'c'.repeat(43),
      code_challenge_method: 'S256',
      resource,
      scope: 'mcp',
      state: 'state',
    })
    const page = await send(`/authorize?${query}`)
    const html = await page.text()
    expect(page.status).toBe(200)
    expect(html).toContain('holder')
    expect(html).not.toContain('(Member)')
    const approved = await send('/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams({ consent: formValue(html, 'consent'), decision: 'approve' }).toString(),
    })
    expect(approved.status).toBe(303)
    expect(approved.headers.get('location')).toMatch(/^https:\/\/client\.example\/callback\?code=/)
    expect(application.calls).toEqual([])
  })

  it('shows the connection page on current facts', async () => {
    const session = await signedIn('holder', 'user-holder')
    application.answer = confirm()
    const connect = await visit(session, '/connect')
    expect(connect.status).toBe(200)
    // Hermes needs a local robot, which only a standalone administrator can create.
    expect(await connect.text()).not.toContain('Hermes')
    application.answer = confirm({ status: 'inactive' })
    expect((await visit(session, '/connect')).status).toBe(403)
    expect(lookups()).toHaveLength(2)
  })
})
