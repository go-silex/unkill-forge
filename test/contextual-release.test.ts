import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../src/config'
import { db, inheriting } from './actor-projection-helpers'
import { contextualActor, contextualDocument } from './contextual-documents'
import { contextual, type Facts, type Sent } from './contextual-operation-harness'
import { owned, withdrawnAtEachRead } from './contextual-release-harness'
import { audits, mcp, setupDelegatedOperations, token, toolResult } from './delegated-operation-harness'
import { manage, provider, setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// Who gets the answer of a group search or an audience change under a contextual authority, when the
// Manager rank or the identity ends while it is prepared (`releaseToManager`).
setupStorage()
setupOidc()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const powers = {
  target_internal: true,
  open_identified: true,
  open_anonymous: true,
  inherited_rank: 'reader' as const,
}
const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
// A grant that makes its members Managers.
const team = { reference: 'grp-team', affiliation: 'internal', access: 'manager' } as const

type Group = { affiliation?: 'internal'; hidden?: true; eligible?: false }
const directory: Record<string, Group> = {
  'grp-partners': {},
  'grp-others': {},
  'grp-elsewhere': { eligible: false },
  'grp-team': { affiliation: 'internal' },
  'grp-hidden': { hidden: true },
}
const shown = (ref: string) => {
  const { affiliation = 'external', hidden, eligible = true } = directory[ref] ?? { hidden: true }
  if (hidden) return { ref, discoverable: false, active: true }
  return {
    ref,
    discoverable: true,
    active: true,
    eligible,
    label: `Label ${ref}`,
    kind: 'team',
    affiliation,
  }
}

function installed() {
  const app: {
    asked: number
    facts: Partial<Facts>
    fails?: 'down' | 'mismatch'
    during?: () => Promise<unknown>
  } = {
    asked: 0,
    facts: {},
  }
  const administration = { global: false, scopes: [] }
  const empty = { status: 'active', affiliation: 'internal', administration, groups: [], contexts: [] }
  const { target } = contextual(async ({ path, body }: Sent) => {
    if (!path.endsWith('/groups')) return { body: { ...body, facts: { ...empty, ...app.facts } } }
    app.asked += 1
    await app.during?.()
    const { search, describe: refs, ...echo } = body as Record<string, unknown>
    if (app.fails === 'down') return { status: 503, body: {} }
    if (app.fails) return { status: 403, body: { ...echo, error: { class: 'identity_mismatch' } } }
    if (refs) return { body: { ...body, groups: (refs as string[]).map(shown) } }
    const found = Object.keys(directory).filter((ref) => search && !directory[ref].hidden)
    return { body: { ...echo, groups: found.map(shown), next_cursor: null } }
  })
  return { app, target }
}

async function connection() {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'user-1')
  const flow = await authorize(send, person, false)
  return (await tokens(await flow.exchange())).access_token
}
const call = async (bearer: string, target: Runtime, name: string, args: object) =>
  (await toolResult(await mcp(bearer, name, args, 'tools/call', target))).value

const stored = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
    ])
  ).map(({ results }) => results)
const granted = async () => {
  const { results } = await db.prepare('SELECT delegated_group AS ref FROM artefact_grants').all()
  return results.map(({ ref }) => ref)
}

const lostRank = { error: 'forbidden', message: 'manager access is required' }
const seed = { slug: 'doc', context: a, owner: 'user-1' } as const
const add = (reference: string) => ({ slug: 'doc', groups: [{ reference, access: 'reader' }] })
// Each asks the application about groups, then refuses or answers with what it learned.
const exchanging: [string, object][] = [
  ['list_groups', { slug: 'doc' }],
  ['set_audience', add('grp-others')],
  ['set_audience', add('grp-elsewhere')],
]
// What becomes of the document while the application answers.
const meanwhile: [string, () => Promise<unknown>][] = [
  ['unchanged', () => Promise.resolve()],
  ['deleted', () => db.prepare('UPDATE artefacts SET deleted_at = 1').run()],
  ['no longer theirs', () => owned('user-9')],
]

describe.each([
  ['a personal credential', () => token('user-1')],
  ['OAuth', connection],
] as const)('MCP with %s', (_, connect) => {
  it.each([
    ['no group', []],
    ['a group', [partners]],
  ])('checks the rank after everything it reads, with %s', async (_, grants) => {
    const bearer = await connect()
    const { app, target } = installed()
    await contextualDocument({ ...seed, grants: [...grants] })
    await contextualActor('user-9')
    app.facts = { contexts: [inheriting(a, powers)] }
    const before = await stored()
    const empty: [string, object] = ['set_audience', { slug: 'doc', groups: [] }]
    for (const [name, args] of [...exchanging, empty]) {
      const answers = await withdrawnAtEachRead(target, (through) => call(bearer, through, name, args))
      expect(answers.length).toBeGreaterThan(1)
      expect(answers).toEqual(answers.map(() => lostRank))
      // Without a group to describe, the empty change asks the application nothing.
      if (!grants.length && args === empty[1]) continue
      await owned('user-1')
      app.during = () => owned('user-9')
      expect(await call(bearer, target, name, args)).toEqual(lostRank)
      app.during = undefined
    }
    await owned('user-1')
    expect(await stored()).toEqual(before)
  })

  it('searches for a Manager only, and says what cannot be added', async () => {
    const bearer = await connect()
    const { app, target } = installed()
    await contextualDocument({ ...seed, grants: [partners] })
    await contextualActor('user-9')
    const search = () => call(bearer, target, 'list_groups', { slug: 'doc' })
    const reasons = async () => {
      const { groups } = await search()
      return groups.map(({ reference, addable, reason }: Record<string, unknown>) => [
        reference,
        addable || reason,
      ])
    }
    app.facts = { contexts: [inheriting(a, powers)] }
    expect(await reasons()).toEqual([
      ['grp-partners', true],
      ['grp-others', true],
      ['grp-elsewhere', 'target_not_eligible'],
      ['grp-team', true],
    ])
    app.facts = { contexts: [inheriting(a)] }
    expect(await reasons()).toEqual([
      ['grp-partners', 'power_missing'],
      ['grp-others', 'power_missing'],
      ['grp-elsewhere', 'power_missing'],
      ['grp-team', true],
    ])
    // An outage stays temporary, even for who lost the rank meanwhile.
    app.fails = 'down'
    app.during = () => owned('user-9')
    expect(await search()).toMatchObject({ error: 'unavailable', retryable: true })
  })

  it('reports as done a change that ends the Manager access of its author', async () => {
    const bearer = await connect()
    const { app, target } = installed()
    await contextualDocument({ ...seed, owner: 'user-9', grants: [team] })
    app.facts = { groups: ['grp-team'], contexts: [inheriting(a, powers)] }
    const lower = { slug: 'doc', groups: [{ reference: 'grp-team', access: 'reader' }] }
    const { presentation } = (await call(bearer, target, 'set_audience', lower)).audience
    const change = () => call(bearer, target, 'set_audience', { ...lower, presentation })
    expect(await change()).toMatchObject({ visibility: 'private' })
    expect(await granted()).toEqual(['grp-team'])
    expect((await change()).error).toBe('forbidden')
  })
})

// The grant and its client stay valid: only the access issued from them ends.
async function endAccess({ env }: Runtime) {
  const { keys } = await env.OAUTH_KV.list()
  const issued = keys.filter(({ name }) => !/^(grant|client):/.test(name))
  expect(issued.length).toBeGreaterThan(0)
  await Promise.all(issued.map(({ name }) => env.OAUTH_KV.delete(name)))
}

describe.each(exchanging)('%s %j', (name, args) => {
  it.each(meanwhile)('says only that the access ended, the document %s', async (_, change) => {
    const bearer = await connection()
    const { app, target } = installed()
    await contextualDocument({ ...seed, grants: [partners] })
    await contextualActor('user-9')
    app.facts = { contexts: [inheriting(a, powers)] }
    app.during = async () => {
      await endAccess(target)
      await change()
    }
    expect(await call(bearer, target, name, args)).toEqual({
      error: 'forbidden',
      message: 'This credential is no longer valid',
    })
    expect(await granted()).toEqual(['grp-partners'])
  })

  it.each(meanwhile)('says only that the identity was refused, the document %s', async (_, change) => {
    const bearer = await token('user-1')
    const { app, target } = installed()
    await contextualDocument({ ...seed, grants: [partners] })
    await contextualActor('user-9')
    app.facts = { contexts: [inheriting(a, powers)] }
    app.during = change
    app.fails = 'mismatch'
    expect(await call(bearer, target, name, args)).toEqual({
      error: 'forbidden',
      message: 'This identity has no access',
    })
    expect(await granted()).toEqual(['grp-partners'])
  })
})

describe('an application service that manages the document', () => {
  afterEach(() => vi.unstubAllGlobals())

  // The access of a service, issued by the identity provider that Forge trusts.
  async function serviceAccess() {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256' }
    const { issuer } = provider
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      if (String(input) === `${issuer}/jwks`) return Response.json({ keys: [jwk] })
      return Response.json({
        issuer,
        jwks_uri: `${issuer}/jwks`,
        authorization_endpoint: `${issuer}/authorize`,
      })
    })
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(`${manage}/mcp`)
      .setSubject('service-42')
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey)
  }
  const hidden = { ...partners, reference: 'grp-hidden' }
  const managing = { contexts: [inheriting(a, { inherited_rank: 'manager' })] }

  // What is recorded of the operations since the last look, which the service never sees.
  const recorded = async () => {
    const outcomes = (await audits()).map(({ detail }) => [detail.outcome, detail.directory, detail.context])
    await db.prepare("DELETE FROM audit_log WHERE action = 'authority.lookup'").run()
    return outcomes
  }

  it.each(['answers', 'down'] as const)(
    'learns nothing of a hidden grant, the directory: %s',
    async (state) => {
      const bearer = await serviceAccess()
      const { app, target } = installed()
      app.facts = managing
      if (state === 'down') app.fails = state
      const answers = new Set<string>()
      for (const grants of [[hidden], []]) {
        await db.batch([db.prepare('DELETE FROM artefact_grants'), db.prepare('DELETE FROM artefacts')])
        await contextualDocument({ ...seed, owner: 'user-9', grants })
        const before = await stored()
        for (const reference of ['grp-hidden', 'grp-unknown', 'grp-others', 'grp-team']) {
          app.asked = 0
          answers.add(JSON.stringify(await call(bearer, target, 'set_audience', add(reference))))
          // A new group is refused before the directory is asked (CTX-S32). Only a stored one needs its answer,
          // whose absence stays recorded as an outage.
          const held = grants.length > 0 && reference === 'grp-hidden'
          expect(app.asked).toBe(held ? 1 : 0)
          expect(await recorded()).toEqual([
            [held && state === 'down' ? 'unavailable' : 'denied', held ? 'groups.describe' : null, a],
          ])
        }
        expect(await stored()).toEqual(before)
      }
      expect(answers.size).toBe(1)
      expect(JSON.parse([...answers][0])).toMatchObject({ error: 'forbidden', reason: 'ceiling_route' })
    },
  )

  it('leaves the outage recorded when its Manager access ends while the directory is asked', async () => {
    const bearer = await serviceAccess()
    const { app, target } = installed()
    app.facts = { groups: ['grp-team'] }
    await contextualDocument({ ...seed, owner: 'user-9', grants: [hidden, team] })
    app.fails = 'down'
    const lowering = "UPDATE artefact_grants SET access = 'reader' WHERE delegated_group = 'grp-team'"
    app.during = () => db.prepare(lowering).run()
    const before = await stored()
    const refused = await call(bearer, target, 'set_audience', add('grp-hidden'))
    expect(refused).toMatchObject({ error: 'forbidden' })
    expect(refused).not.toHaveProperty('reason')
    expect(refused).not.toHaveProperty('groups')
    expect(await recorded()).toEqual([['unavailable', 'groups.describe', a]])
    const lowered = JSON.stringify(before).replace('"access":"manager"', '"access":"reader"')
    expect(JSON.stringify(await stored())).toBe(lowered)
  })

  it('is told that its access ended, not of the outage, when both happen while the directory is asked', async () => {
    const bearer = await serviceAccess()
    const { app, target } = installed()
    app.facts = managing
    await contextualDocument({ ...seed, owner: 'user-9', grants: [hidden] })
    app.fails = 'down'
    const later = Date.now() + 301_000
    app.during = async () => vi.spyOn(Date, 'now').mockReturnValue(later)
    const refused = await call(bearer, target, 'set_audience', add('grp-hidden'))
    vi.restoreAllMocks()
    expect(refused).toMatchObject({ error: 'forbidden' })
    expect(refused).not.toHaveProperty('reason')
    expect(await recorded()).toEqual([['denied', 'groups.describe', a]])
  })

  it('is told of an outage when it names no group, as a person always is', async () => {
    const bearer = await serviceAccess()
    const { app, target } = installed()
    await contextualDocument({ ...seed, owner: 'user-9', grants: [partners] })
    app.fails = 'down'
    const temporary = { error: 'unavailable', retryable: true }
    app.facts = managing
    expect(await call(bearer, target, 'set_audience', { slug: 'doc', groups: [] })).toMatchObject(temporary)
    expect(await recorded()).toEqual([['unavailable', 'groups.describe', a]])
    const person = await token('user-1')
    app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'manager' })] }
    for (const reference of ['grp-partners', 'grp-others']) {
      expect(await call(person, target, 'set_audience', add(reference))).toMatchObject(temporary)
      expect(await recorded()).toEqual([['unavailable', 'groups.describe', a]])
    }
  })
})
