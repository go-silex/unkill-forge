import { describe, expect, it, vi } from 'vitest'
import { db } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  directory,
  groupQueries,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { type Browser, manage, setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
setupDelegatedOperations()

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
const french = { ...runtime, config: { ...runtime.config, locale: 'fr' as const } }
const restricted = (target = runtime) => ({
  ...target,
  config: { ...target.config, externalSharing: { restricted: true as const } },
})

describe('delegated access page', () => {
  it('shows the current facts and their source, with groups the person may not see as a count', async () => {
    const session = await signedIn('scoped', 'user-scoped')
    application.answer = directory(
      {
        groups: ['grp-team', 'grp-secret', 'grp-old'],
        administration: { global: false, scopes: ['grp-team', 'grp-other', 'grp-veiled'] },
        external_sharing: true,
      },
      {
        'grp-team': { label: 'Editorial' },
        'grp-other': { label: 'Print' },
        'grp-old': { label: 'Former desk', active: false },
        'grp-secret': {},
        'grp-veiled': {},
      },
    )
    const html = await (await visit(session, '/account', {}, restricted())).text()
    for (const shown of [
      'app.example',
      'user-scoped',
      'Administrator of these groups:',
      'Editorial',
      'Print',
      'Former desk',
      'Inactive',
      '1 group the application does not let you see.',
      'Yes. You can open new external access',
      'No group is chosen for it in Forge.',
    ])
      expect(html).toContain(shown)
    expect(html).not.toContain('grp-secret')
    expect(html).not.toContain('grp-veiled')
    // A scope is not a rank: no global administration, page or link.
    expect(html).not.toContain('Global administrator')
    expect(html).not.toContain('href="/admin/')
    expect(html).not.toMatch(/name="(?:role|affiliation|group)"/)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries()).toHaveLength(1)
    expect((await audits()).map(({ detail }) => detail.outcome)).toEqual(['allowed'])
    expect(await db.prepare('SELECT count(*) AS n FROM groups').first('n')).toBe(0)
  })

  it('serves an external member and a global administrator, each on their own facts', async () => {
    const session = await signedIn('person', 'user-person')
    application.answer = confirm({ affiliation: 'external' })
    const member = await (await visit(session, '/account', {}, restricted(french))).text()
    for (const shown of ['Externe', 'Aucune', 'Aucun groupe.', 'Non. Vous ne pouvez pas ouvrir'])
      expect(member).toContain(shown)
    expect(groupQueries()).toHaveLength(0)
    application.answer = confirm({ administration: { global: true, scopes: [] } })
    const admin = await (await visit(session, '/account')).text()
    expect(admin).toContain('Global administrator')
    expect(admin).toContain('Not restricted on this instance')
    expect(admin).not.toContain('No group is chosen for it in Forge.')
    expect(admin).toContain('Administration</a>')
    expect(member).not.toContain('Administration</a>')
    for (const path of ['members', 'bots', 'owners']) expect(admin).not.toContain(`href="/admin/${path}"`)
  })

  it('tells an outage from a refusal in both languages, naming nothing and offering revocation', async () => {
    const session = await signedIn('person', 'user-person')
    const outage = [
      [runtime, 'This is not a refusal.'],
      [french, 'Ce n’est pas un refus.'],
    ] as const
    // The actor is confirmed, then its groups are not: no partial page.
    const partial = directory({ groups: ['grp-secret'] }, { 'grp-secret': { label: 'Secret desk' } })
    for (const [target, text] of outage)
      for (const answer of [
        () => 'fail' as const,
        (call: Parameters<typeof partial>[0]) =>
          call.path.endsWith('/groups') ? ('fail' as const) : partial(call),
      ]) {
        application.answer = answer
        const response = await visit(session, '/account', {}, target)
        const html = await response.text()
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(html).toContain(text)
        expect(html).toContain('href="/connections"')
        expect(html).toContain('href="/tokens"')
        expect(html).not.toContain('Secret desk')
        expect(html).not.toContain('grp-secret')
      }
    application.answer = confirm({ status: 'inactive', groups: ['grp-secret'] })
    for (const [target, text] of [
      [runtime, 'This is a refusal, not an outage'],
      [french, 'C’est un refus, pas une panne'],
    ] as const) {
      const response = await visit(session, '/account', {}, target)
      const html = await response.text()
      expect(response.status).toBe(403)
      expect(html).toContain(text)
      expect(html).toContain('href="/connections"')
      expect(html).not.toContain('grp-secret')
    }
  })
})

describe('delegated own connections', () => {
  const send = standalone({ ALLOW_DCR: 'true' })
  const grantId = (code: string) => code.split(':')[1]
  const session = (browser: Browser) => ({ cookie: browser.cookieHeader() })
  const uses = async (bearer: string) => (await mcp(bearer, 'list_short_links')).status

  it('ends only the chosen connection of its holder, without the application', async () => {
    const person = await mockProvider().signedIn(send, 'connected-person')
    const first = await authorize(send, person, false)
    const second = await authorize(send, person, false)
    const held = [await tokens(await first.exchange()), await tokens(await second.exchange())]
    await post(session(person), '/tokens', { action: 'create', name: 'Assistant' })
    const [chosen, kept] = [grantId(first.code), grantId(second.code)]
    application.calls = []
    application.answer = () => 'fail'
    const html = await (await visit(session(person), '/connections')).text()
    expect(html).toContain('Gate 0 Test Client')
    expect(html).toContain('Unverified name')
    expect(html).toContain('client.example')
    expect(html).toContain(`value="${chosen}"`)
    expect(html).toContain(`value="${kept}"`)
    expect(html).toContain('The time you authorized each one tells them apart')
    expect(html).not.toContain('forge-account__role')

    // Someone else's connection is not found, and stays.
    const other = await signedIn('other', 'user-other')
    expect(await (await visit(other, '/connections')).text()).toContain('No recorded authorization')
    expect((await post(other, '/connections', { action: 'revoke', id: chosen })).status).toBe(303)
    expect(await db.prepare('SELECT count(*) AS n FROM oauth_grant_revocations').first('n')).toBe(0)
    const holder = await db
      .prepare("SELECT member_id FROM identities WHERE subject = 'connected-person'")
      .first<string>('member_id')
    for (const id of [`${holder}:${chosen}`, '', 'x'.repeat(65)])
      expect((await post(other, '/connections', { action: 'revoke', id })).status).toBe(400)

    expect((await post(session(person), '/connections', { action: 'revoke', id: chosen })).status).toBe(303)
    expect(application.calls).toEqual([])
    application.answer = confirm()
    expect(await uses(held[0].access_token)).toBe(401)
    expect((await first.refresh(held[0].refresh_token)).status).toBe(400)
    expect(await uses(held[1].access_token)).toBe(200)
    expect((await second.refresh(held[1].refresh_token)).status).toBe(200)
    expect(await db.prepare('SELECT count(*) AS n FROM api_tokens WHERE revoked_at IS NULL').first('n')).toBe(
      1,
    )
    const after = await (await visit(session(person), '/connections')).text()
    expect(after).not.toContain(`value="${chosen}"`)
    expect(after).toContain(`value="${kept}"`)
  })

  it('refuses the connection from the database alone when its provider records stay', async () => {
    const person = await mockProvider().signedIn(send, 'connected-person')
    const connection = await authorize(send, person, false)
    const held = await tokens(await connection.exchange())
    const kv = runtime.env.OAUTH_KV
    const stuck = new Proxy(kv, {
      get(target, key) {
        if (key === 'delete') return () => Promise.reject(new Error('KV unavailable'))
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = grantId(connection.code)
    const target = { ...runtime, env: { ...runtime.env, OAUTH_KV: stuck } }
    expect((await post(session(person), '/connections', { action: 'revoke', id }, target)).status).toBe(303)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    expect(await uses(held.access_token)).toBe(401)
    expect(await (await visit(session(person), '/connections')).text()).not.toContain(`value="${id}"`)
  })

  it('never presents a connection as working after a sign-out, and still revokes it', async () => {
    const idp = mockProvider()
    const connection = await authorize(send, await idp.signedIn(send, 'connected-person'), false)
    const held = await tokens(await connection.exchange())
    const id = grantId(connection.code)
    expect((await idp.backchannel(send, 'sign-out', { sub: 'connected-person' })).status).toBe(200)
    const person = session(await idp.signedIn(send, 'connected-person'))
    expect(await uses(held.access_token)).toBe(401)
    application.calls = []
    application.answer = () => 'fail'
    for (const [target, recorded, delay] of [
      [runtime, 'Recorded authorization. It may already have ended.', 'may not appear at once'],
      [french, 'Autorisation enregistrée. Elle a peut-être déjà pris fin.', 'peut ne pas apparaître'],
    ] as const) {
      const html = await (await visit(person, '/connections', {}, target)).text()
      const row = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'))
      expect(row).toContain(`value="${id}"`)
      expect(row).toContain(recorded)
      expect(html).toContain(delay)
    }
    expect((await post(person, '/connections', { action: 'revoke', id })).status).toBe(303)
    expect(await (await visit(person, '/connections')).text()).not.toContain(`value="${id}"`)
    expect(application.calls).toEqual([])
  })

  it('tells two authorizations of the same client apart, in the list and before revoking', async () => {
    const person = await mockProvider().signedIn(send, 'connected-person')
    const codes = [await authorize(send, person, false), await authorize(send, person, false)]
    // The same minute, a few seconds apart, as after a quick reconnect.
    for (const [index, { code }] of codes.entries()) {
      const [holder, id] = code.split(':')
      const key = `grant:${holder}:${id}`
      const grant = await runtime.env.OAUTH_KV.get<object>(key, 'json')
      const createdAt = 1_768_471_200 + index * 7
      await runtime.env.OAUTH_KV.put(key, JSON.stringify({ ...grant, createdAt }))
    }
    for (const target of [runtime, french]) {
      const html = await (await visit(session(person), '/connections', {}, target)).text()
      const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>')).split('</tr>').slice(0, 2)
      const shown = rows.map(
        (row) => row.match(/<time[^>]*>([^<]*:07[^<]*|[^<]*:00[^<]*)<\/time>/)?.[1] ?? '',
      )
      expect(new Set(shown).size).toBe(2)
      for (const [index, row] of rows.entries()) {
        expect(row).toContain(`value="${grantId(codes[1 - index].code)}"`)
        expect(row).toContain(`${target === french ? 'Autorisée le' : 'Authorized on'} ${shown[index]}.`)
      }
    }
  })

  it('no longer lists a connection that its client revoked', async () => {
    const person = await mockProvider().signedIn(send, 'connected-person')
    const connection = await authorize(send, person, false)
    const held = await tokens(await connection.exchange())
    const listed = async () => (await visit(session(person), '/connections')).text()
    expect(await listed()).toContain(`value="${grantId(connection.code)}"`)
    expect((await connection.revoke(held.refresh_token)).status).toBe(200)
    expect(await listed()).not.toContain(`value="${grantId(connection.code)}"`)
  })

  it('reports no revocation when the database cannot record it', async () => {
    const person = await mockProvider().signedIn(send, 'connected-person')
    const connection = await authorize(send, person, false)
    const held = await tokens(await connection.exchange())
    await db.exec(
      "CREATE TRIGGER refuse_revocation BEFORE INSERT ON oauth_grant_revocations BEGIN SELECT RAISE(ABORT, 'unavailable'); END",
    )
    const fields = { action: 'revoke', id: grantId(connection.code) }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await post(session(person), '/connections', fields)
    error.mockRestore()
    await db.exec('DROP TRIGGER refuse_revocation')
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await uses(held.access_token)).toBe(200)
  })

  it('adds neither page nor menu entry to a standalone installation', async () => {
    const person = await mockProvider().signedIn(send, 'local-person')
    for (const path of ['/account', '/connections'])
      expect((await person.request(path)).status, path).toBe(404)
  })
})

describe('administrator recovery', () => {
  it('comes from the application alone, with no global administrator left and no local fallback', async () => {
    const session = await signedIn('chief', 'user-chief')
    await db.prepare("UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal'").run()
    const members = async () =>
      JSON.stringify((await db.prepare('SELECT * FROM members ORDER BY id').all()).results)
    const before = await members()
    application.answer = confirm()
    expect((await visit(session, '/admin/deleted')).status).toBe(403)
    // The application names an administrator again: the next request is served, and Forge stored nothing.
    application.answer = confirm({ administration: { global: true, scopes: [] } })
    expect((await visit(session, '/admin/deleted')).status).toBe(200)
    application.answer = confirm()
    expect((await visit(session, '/admin/deleted')).status).toBe(403)
    expect(await members()).toBe(before)
  })
})
