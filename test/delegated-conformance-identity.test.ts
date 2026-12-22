import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hashSecret } from '../src/core/index'
import { db, localMember } from './actor-projection-helpers'
import {
  agentClient,
  all,
  connect,
  consent,
  createToken,
  type Document,
  document,
  each,
  expectAgreedAudit,
  person,
  post,
  SyntheticApplication,
  sessionOf,
  signIn,
  state,
  toolOutcome,
} from './conformance-fixture'
import {
  application,
  audits,
  groupQueries,
  instance,
  lookups,
  mcp,
  setupDelegatedOperations,
  visit,
} from './delegated-operation-harness'
import { manage, provider, setupStorage } from './http'
import { tokens } from './oauth-flow'
import { setupOidc } from './oidc'

// ADR-0002 §10, scenarios 9 and 11 and the administration controls, on the real credentials.
setupStorage()
setupDelegatedOperations()
afterEach(async () => {
  vi.unstubAllGlobals()
  await expectAgreedAudit()
})

const ada = 'user-ada'
const human = { kind: 'human', subject: ada }
const lastActor = () => lookups().at(-1)?.body.actor as { kind: string; subject: string; represents?: object }
const globalAdmin = { administration: { global: true, scopes: [] } }

describe('the agents of one person', () => {
  setupOidc()

  // The agent of one successful call. Its audit entry names it and the person (`expectAgreedAudit`).
  async function agentOf(bearer: string, shared: Document) {
    expect(await agentClient('connection', bearer).tag(shared, 'used')).toBe('done')
    expect(lastActor()).toMatchObject({ kind: 'agent', represents: human })
    const [entry] = (await audits()).slice(-1)
    expect(entry.detail.subject).toEqual({ instance, subject: lastActor().subject, represents: ada })
    return lastActor().subject
  }

  it('are one per consent, kept by refresh, and a new consent ends none', async () => {
    new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const browser = await signIn(ada)
    const first = await consent(browser)
    const one = await agentOf(first.access_token, shared)
    const refreshed = await tokens(await first.refresh(first.refresh_token))
    expect(await agentOf(refreshed.access_token, shared)).toBe(one)
    // The same client, authorized again: another agent, and the first authorization still works.
    const again = await consent(browser, first.params.client_id)
    expect(await agentOf(again.access_token, shared)).not.toBe(one)
    expect(await agentOf(refreshed.access_token, shared)).toBe(one)
    expect(groupQueries()).toEqual([])
  })

  it('end one by one in Forge, which leaves the others', async () => {
    new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const browser = await signIn(ada)
    const [ended, kept] = [await consent(browser), await consent(browser)]
    const oldToken = await createToken(browser)
    const oldId = await db.prepare('SELECT id FROM api_tokens').first<string>('id')
    const newToken = await createToken(browser)
    const agents = []
    for (const bearer of [ended.access_token, kept.access_token, oldToken, newToken])
      agents.push(await agentOf(bearer, shared))
    expect(new Set(agents).size).toBe(4)

    // Ending a connection or a token in Forge asks the application nothing and leaves the others.
    const asked = application.calls.length
    const revoke = (path: string, id: string) => post(sessionOf(browser), path, { action: 'revoke', id })
    expect((await revoke('/connections', ended.code.split(':')[1])).status).toBe(303)
    expect((await revoke('/tokens', `${oldId}`)).status).toBe(303)
    for (const bearer of [ended.access_token, oldToken])
      expect((await mcp(bearer, 'list_artefacts')).status).toBe(401)
    expect((await ended.refresh(ended.refresh_token)).status).toBe(400)
    expect(application.calls).toHaveLength(asked)
    expect(await agentOf(kept.access_token, shared)).toBe(agents[1])
    expect(await agentOf(newToken, shared)).toBe(agents[3])
  })

  it('all stop when the application withdraws the person, and none is revoked', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const browser = await signIn(ada)
    const [first, second] = [await consent(browser), await consent(browser)]
    const bearers = [first.access_token, second.access_token, await createToken(browser)]
    const agents = async () => {
      const subjects = []
      for (const bearer of bearers) subjects.push(await agentOf(bearer, shared))
      return subjects
    }
    const known = await agents()
    expect(new Set(known).size).toBe(3)

    // The application knows the person only: it has no agent to withdraw.
    const status = (value: 'active' | 'inactive') =>
      app.member(ada, (entry) => {
        entry.status = value
      })
    status('inactive')
    const before = await state()
    for (const bearer of bearers)
      expect(await agentClient('connection', bearer).tag(shared, 'late')).toBe('refused')
    expect((await audits()).slice(-3).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual(
      Array(3).fill(['confirmed', 'denied']),
    )
    expect(await state()).toEqual(before)

    status('active')
    expect(await agents()).toEqual(known)
  })

  it('and the browser are refused, not revoked, for a person the application does not know', async () => {
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const clients = await connect(ada)
    expect(await each(clients, (client) => client.tag(shared, 'known'))).toEqual(all('done'))
    expect(
      lookups()
        .slice(-3)
        .map(({ body }) => body.actor),
    ).toMatchObject([human, { kind: 'agent', represents: human }, { kind: 'agent', represents: human }])

    app.change(({ people }) => people.delete(ada))
    const before = await state()
    expect(await each(clients, (client) => client.tag(shared, 'unknown'))).toEqual(all('refused'))
    expect((await audits()).slice(-3).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual(
      Array(3).fill(['refused', 'denied']),
    )
    expect(await state()).toEqual(before)
    app.change(({ people }) => people.set(ada, person(['grp-team'])))
    expect(await each(clients, (client) => client.tag(shared, 'known-again'))).toEqual(all('done'))
  })

  it('never include a local robot, refused without asking the application', async () => {
    new SyntheticApplication({ [ada]: person() })
    await document('internal', {}, { internal: 'editor' })
    const bearer = `fgt_${'r'.repeat(43)}`
    const id = crypto.randomUUID()
    await db.batch([
      db
        .prepare(`INSERT INTO members (id, name, kind, role, status, created_at, generation)
          VALUES (?, 'Synthetic robot', 'bot', 'admin', 'active', 1, 1)`)
        .bind(id),
      db
        .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
          VALUES (?, ?, 'Synthetic robot token', ?, ?, 1)`)
        .bind(crypto.randomUUID(), id, bearer.slice(0, 12), await hashSecret(bearer)),
    ])
    const before = await state()
    for (const [tool, args] of [
      ['list_artefacts', {}],
      ['set_artefact_tags', { slug: 'internal', tags: ['robot'] }],
    ] as const)
      expect(await toolOutcome(await mcp(bearer, tool, args))).toBe('refused')
    expect(application.calls).toEqual([])
    expect((await audits()).map(({ detail }) => [detail.confirmation, detail.outcome])).toEqual(
      Array(2).fill(['unbound', 'denied']),
    )
    expect(await state()).toEqual(before)
  })
})

describe('an application service', () => {
  const issuer = provider.issuer
  // The identity source, whose published keys a test can rotate.
  async function identitySource() {
    const published: JWK[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === `${issuer}/.well-known/openid-configuration`)
        return Response.json({
          issuer,
          jwks_uri: `${issuer}/jwks`,
          authorization_endpoint: `${issuer}/authorize`,
        })
      if (url === `${issuer}/jwks`) return Response.json({ keys: published })
      return new Response(null, { status: 404 })
    })
    return async (kid: string) => {
      const { publicKey, privateKey } = await generateKeyPair('ES256')
      published.push({ ...(await exportJWK(publicKey)), kid, alg: 'ES256' })
      return (subject: string) => {
        const now = Math.floor(Date.now() / 1000)
        return new SignJWT({})
          .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid })
          .setIssuer(issuer)
          .setAudience(`${manage}/mcp`)
          .setSubject(subject)
          .setIssuedAt(now)
          .setExpirationTime(now + 300)
          .sign(privateKey)
      }
    }
  }

  it('stays one subject and one author across keys, and is refused when misdescribed', async () => {
    const service = 'service-42'
    const app = new SyntheticApplication({ [ada]: person(['grp-team']) }, { [service]: person(['grp-team']) })
    const shared = await document('shared', { 'grp-team': 'editor' })
    const rotate = await identitySource()
    const [oldKey, newKey] = [await rotate('k1'), await rotate('k2')]
    const bearers = [await oldKey(service), await newKey(service)]
    for (const bearer of bearers) {
      expect(await agentClient('token', bearer).tag(shared, `tag-${bearers.indexOf(bearer)}`)).toBe('done')
      expect(lastActor()).toEqual({ kind: 'service', subject: service })
    }
    const { results } = await db
      .prepare(`SELECT DISTINCT m.delegated_subject AS subject, l.member_id AS id FROM audit_log l
        JOIN members m ON m.id = l.member_id WHERE l.action = 'artefact.tags'`)
      .all<{ subject: string }>()
    expect(results).toHaveLength(1)
    expect(results[0].subject).toBe(service)

    const before = await state()
    const [, bearer] = bearers
    // A person's subject sent as a service is another kind, whatever that person may do.
    expect(await agentClient('token', await newKey(ada)).tag(shared, 'person')).toBe('refused')
    for (const administration of [
      { global: true, scopes: [] },
      { global: false, scopes: ['grp-team'] },
    ]) {
      app.change(({ services }) => services.set(service, person(['grp-team'], { administration })))
      expect(await agentClient('token', bearer).tag(shared, 'administrator')).toBe('refused')
    }
    expect((await audits()).slice(-3).map(({ detail }) => detail.outcome)).toEqual(Array(3).fill('denied'))
    expect(await state()).toEqual(before)
    app.change(({ services }) => services.set(service, person(['grp-team'])))
    expect(await agentClient('token', bearer).tag(shared, 'back')).toBe('done')
  })
})

describe('administration', () => {
  setupOidc()

  it('may lose its last global administrator, whom only the application restores', async () => {
    const app = new SyntheticApplication({ [ada]: person([], globalAdmin) })
    const orphan = await document('orphan')
    const browser = await signIn(ada)
    const session = sessionOf(browser)
    const bearer = await createToken(browser)
    const redirect = (from: string) =>
      mcp(bearer, 'set_redirects', { add: [{ fromPrefix: from, toPrefix: '/a/orphan/' }], remove: [] })
    const pages = async () => [
      (await visit(session, '/admin/deleted')).status,
      (await visit(session, '/artefacts/orphan')).status,
    ]
    expect(await pages()).toEqual([200, 200])

    app.member(ada, (entry) => Object.assign(entry, person()))
    // A local administrator row is no way back.
    await db.prepare("UPDATE members SET role = 'admin' WHERE kind = 'human'").run()
    const before = await state()
    expect(await pages()).toEqual([403, 404])
    expect(await agentClient('token', bearer).tag(orphan, 'late')).toBe('refused')
    expect(await toolOutcome(await redirect('/a/legacy/'))).toBe('refused')
    expect(await state()).toEqual(before)

    app.member(ada, (entry) => Object.assign(entry, globalAdmin))
    expect(await pages()).toEqual([200, 200])
    expect(await agentClient('token', bearer).tag(orphan, 'back')).toBe('done')
  })

  it('of a group gives no global capability and no rank on its documents', async () => {
    const scoped = { administration: { global: false, scopes: ['grp-team'] } }
    new SyntheticApplication({ [ada]: person([], scoped) })
    const shared = await document('shared', { 'grp-team': 'manager' })
    const clients = await connect(ada)
    // Stale local rights change nothing either.
    await localMember('stale-admin', { role: 'admin' })
    expect(await each(clients, (client) => client.read(shared))).toEqual(all('refused'))
    expect(await each(clients, (client) => client.tag(shared, 'scoped'))).toEqual(all('refused'))
    expect(await each(clients, (client) => client.list())).toEqual(all([]))
    expect((await visit(sessionOf(await signIn(ada)), '/admin/deleted')).status).toBe(403)
  })
})

describe('one catalogue page', () => {
  setupOidc()

  it('is one actor query on each channel, however many rows it holds', async () => {
    new SyntheticApplication({ [ada]: person(['grp-team']) })
    for (const slug of ['one', 'two', 'three']) await document(slug, { 'grp-team': 'reader' })
    for (const client of await connect(ada)) {
      const asked = application.calls.length
      expect((await client.list()).sort()).toEqual(['one', 'three', 'two'])
      expect(application.calls.slice(asked).map(({ path }) => path)).toEqual(['/forge-authority/v1/actor'])
    }
  })
})
