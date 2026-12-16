import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import {
  Browser,
  type Handle,
  manage,
  mcpCall,
  navigation,
  oidcTestSecret,
  provider,
  read,
  runtime,
  sessionCookie,
  setupStorage,
  whoami,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB } = env as typeof env & { DB: D1Database }
const googleIssuer = 'https://accounts.google.com'
const destinationIssuer = 'https://destination.example'
const source = {
  ...provider,
  issuer: googleIssuer,
  tokenAuthMethod: 'client_secret_post',
}
const destination = {
  ...provider,
  id: 'destination',
  issuer: destinationIssuer,
  autoJoin: false,
  accessRequests: false,
}

function cutover(member: string, from: string, toProvider: string, to: string, fromProvider = 'team') {
  return DB.prepare(`INSERT INTO identity_cutovers
    (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(member, fromProvider, from, toProvider, to, 'operator-approval-123')
    .run()
}

async function memberId(subject: string, providerId = 'team') {
  const id = await DB.prepare('SELECT member_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(providerId, subject)
    .first<string>('member_id')
  if (!id) throw new Error(`Missing identity ${providerId}/${subject}`)
  return id
}

// The shared signed OIDC fixture uses /login/team. Route that fixture to the
// destination provider while preserving the actual redirect URI at the Worker.
function destinationFixture(send: Handle) {
  const idp = mockProvider('client_secret_basic', undefined, destinationIssuer)
  const upstream = fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'POST' && new URL(request.url).pathname === '/token') {
      const body = await request.formData()
      expect(body.get('redirect_uri')).toBe(`${manage}/login/destination/callback`)
      body.set('redirect_uri', `${manage}/login/team/callback`)
      const params = new URLSearchParams()
      for (const [key, value] of body) params.append(key, String(value))
      const headers = new Headers(request.headers)
      headers.delete('content-type')
      return upstream(request.url, { method: 'POST', headers, body: params })
    }
    return upstream(input, init)
  })
  const routed: Handle = (path, init) => {
    const url = new URL(path, manage)
    if (url.origin === manage && url.pathname.startsWith('/login/team')) {
      url.pathname = url.pathname.replace('/login/team', '/login/destination')
    }
    return send(url, init)
  }
  return { idp, send: routed }
}

it('moves a signed-in Google member without losing ownership or manual rights, and invalidates old credentials', async () => {
  const oldSend = runtime({ ADMIN_EMAILS: '', AUTH_PROVIDERS: JSON.stringify([source]) })
  const google = mockProvider('client_secret_post', undefined, googleIssuer)
  const claims = {
    token: { email: 'original@example.test', email_verified: true },
    userinfo: { email: 'original@example.test', email_verified: true, teams: ['synced'] },
  }
  const oldBrowser = await google.signedIn(oldSend, 'original', claims)
  const id = await memberId('original')
  const before = await DB.prepare('SELECT role, affiliation, status, generation FROM members WHERE id = ?')
    .bind(id)
    .first<{ role: string; affiliation: string; status: string; generation: number }>()
  expect(before).toMatchObject({ role: 'publisher', affiliation: 'internal', status: 'active' })

  await DB.batch([
    DB.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)
      VALUES ('manual', 'manual', 'Manual', 'internal', NULL, ?, 1)`).bind(id),
    DB.prepare(`INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)
      VALUES ('synced', 'synced', 'Synced', 'internal', 'team', ?, 1)`).bind(id),
    DB.prepare(
      "INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES ('manual', ?, ?, 1)",
    ).bind(id, id),
    DB.prepare(
      "INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES ('synced', ?, NULL, 1)",
    ).bind(id),
  ])
  await google.signedIn(oldSend, 'original', claims)
  expect(
    (
      await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ? ORDER BY group_id')
        .bind(id)
        .all<{ group_id: string }>()
    ).results,
  ).toEqual([{ group_id: 'manual' }, { group_id: 'synced' }])

  const apiToken = await apiAccess(oldBrowser)
  const oauthToken = await oauthAccess(oldSend, oldBrowser)
  expect((await whoami(oldSend, apiToken)).id).toBe(id)
  const call = forgeTools(oldSend, oauthToken)
  const slug = 'cutover-history'
  const url = `${read}/a/${slug}/`
  expect(
    await call('publish', { slug, mode: 'replace', files: [{ path: 'index.html', content: 'first' }] }),
  ).toMatchObject({ revision: 1, url })
  expect(
    await call('publish', { slug, mode: 'replace', files: [{ path: 'index.html', content: 'second' }] }),
  ).toMatchObject({ revision: 2, url })
  const priorHistory = await call('list_revisions', { slug })
  const pending = new Browser(oldSend)
  const pendingCallback = await google.issue(await google.begin(pending), 'original', claims)
  await DB.prepare(`INSERT INTO oauth_consents (token_hash, session_hash, request_url, expires_at)
    SELECT 'pending-consent', id_hash, 'https://example.test/', ? FROM sessions WHERE member_id = ? LIMIT 1`)
    .bind(Date.now() + 60_000, id)
    .run()

  await cutover(id, 'original', 'destination', 'new-subject')
  const after = await DB.prepare('SELECT role, affiliation, status, generation FROM members WHERE id = ?')
    .bind(id)
    .first<NonNullable<typeof before>>()
  expect(after).toMatchObject({ role: before?.role, affiliation: before?.affiliation, status: 'active' })
  expect(after?.generation).toBeGreaterThan(before?.generation ?? 0)
  expect(await memberId('new-subject', 'destination')).toBe(id)
  expect(
    await DB.prepare('SELECT member_id FROM identities WHERE provider = ? AND subject = ?')
      .bind('team', 'original')
      .first(),
  ).toBeNull()
  expect(
    (await DB.prepare('SELECT group_id FROM group_members WHERE member_id = ?').bind(id).all()).results,
  ).toEqual([{ group_id: 'manual' }])
  expect(
    await DB.prepare("SELECT token_hash FROM oauth_consents WHERE token_hash = 'pending-consent'").first(),
  ).toBeNull()
  const audit = await DB.prepare(
    "SELECT member_id, detail_json FROM audit_log WHERE action = 'identity.link'",
  ).first<{ member_id: string; detail_json: string }>()
  expect(audit?.member_id).toBe(id)
  expect(JSON.parse(audit?.detail_json ?? '{}')).toMatchObject({
    sourceProvider: 'team',
    sourceSubject: 'original',
    targetProvider: 'destination',
    targetSubject: 'new-subject',
    approvalRef: 'operator-approval-123',
  })
  expect((await mcpCall(oldSend, apiToken)).status).toBe(401)
  expect((await mcpCall(oldSend, oauthToken)).status).toBe(401)
  expect((await oldBrowser.request('/artefacts', { headers: navigation })).status).toBe(302)
  expect((await pending.request(pendingCallback)).status).not.toBe(302)
  const retry = new Browser(oldSend)
  expect((await google.login(retry, 'original', claims)).status).toBe(403)
  expect(retry.cookie(sessionCookie)).toBeUndefined()

  const finalSend = runtime({
    ADMIN_EMAILS: 'bootstrap@example.test',
    AUTH_PROVIDERS: JSON.stringify([destination]),
    AUTH_DESTINATION_CLIENT_SECRET: oidcTestSecret,
  })
  const final = destinationFixture(finalSend)
  const denied = new Browser(final.send)
  expect((await final.idp.login(denied, 'new-subject', { token: { active_member: false } })).status).not.toBe(
    302,
  )
  expect(denied.cookie(sessionCookie)).toBeUndefined()
  const newBrowser = await final.idp.signedIn(final.send, 'new-subject')
  const newToken = await apiAccess(newBrowser)
  expect((await whoami(finalSend, newToken)).id).toBe(id)
  const newCall = forgeTools(finalSend, newToken)
  expect(await newCall('get_artefact', { slug })).toMatchObject({ owner: { id }, revision: 2, url })
  expect(await newCall('list_revisions', { slug })).toEqual(priorHistory)
  expect(await newCall('read_file', { slug, path: 'index.html', revision: 1 })).toMatchObject({
    text: 'first',
  })

  const sameEmail = {
    token: { email: 'original@example.test', email_verified: true },
    userinfo: { email: 'original@example.test', email_verified: true },
  }
  const unrelated = new Browser(final.send)
  expect((await final.idp.login(unrelated, 'unrelated', sameEmail)).status).toBe(403)
  expect(unrelated.cookie(sessionCookie)).toBeUndefined()
  expect(
    await DB.prepare(
      "SELECT member_id FROM identities WHERE provider = 'destination' AND subject = 'unrelated'",
    ).first(),
  ).toBeNull()
  await final.idp.signedIn(final.send, 'bootstrap')
  const adminId = await memberId('bootstrap', 'destination')
  expect(adminId).not.toBe(id)
  expect(await DB.prepare('SELECT role FROM members WHERE id = ?').bind(adminId).first('role')).toBe('admin')
})

it('rejects bound or retired destinations, stale sources, same-provider moves and removed members atomically', async () => {
  const send = runtime({ ADMIN_EMAILS: '', AUTH_PROVIDERS: JSON.stringify([source]) })
  const google = mockProvider('client_secret_post', undefined, googleIssuer)
  for (const subject of ['alice', 'bob', 'removed']) await google.signedIn(send, subject)
  const alice = await memberId('alice')
  const bob = await memberId('bob')
  const removed = await memberId('removed')
  await DB.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(removed).run()
  await cutover(bob, 'bob', 'destination', 'occupied')
  for (const attempt of [
    () => cutover(alice, 'alice', 'destination', 'occupied'),
    () => cutover(alice, 'wrong-subject', 'destination', 'unused'),
    () => cutover(bob, 'alice', 'destination', 'unused'),
    () => cutover(alice, 'alice', 'team', 'unused'),
    () => cutover(removed, 'removed', 'destination', 'unused'),
  ]) {
    await expect(attempt()).rejects.toThrow()
  }
  expect(await memberId('alice')).toBe(alice)
  expect(await memberId('occupied', 'destination')).toBe(bob)
  expect((await DB.prepare('SELECT source_subject FROM identity_cutovers').all()).results).toEqual([
    { source_subject: 'bob' },
  ])
  expect(
    await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'identity.link'").first('n'),
  ).toBe(1)

  await cutover(alice, 'alice', 'destination', 'alice-new')
  await expect(cutover(alice, 'alice-new', 'team', 'bob', 'destination')).rejects.toThrow()
  expect(await memberId('alice-new', 'destination')).toBe(alice)
  expect(
    await DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'identity.link'").first('n'),
  ).toBe(2)
})
