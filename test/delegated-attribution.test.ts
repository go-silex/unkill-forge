import { env } from 'cloudflare:test'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import {
  actorQuery,
  type ContextualConfirmation,
  confirmContextualActor,
} from '../src/core/actor-confirmation'
import { useApiToken } from '../src/core/admin'
import { attribution } from '../src/core/attribution'
import { auditAttribution, type BoundActor, verifyServiceToken } from '../src/core/delegated-identity'
import { createOwnToken, revokeOwnToken } from '../src/core/own-tokens'
import { setupStorage } from './http'

setupStorage()

const db = (env as typeof env & { DB: D1Database }).DB
const instance = 'forge-example'
const human = (subject: string, at = instance): BoundActor => ({
  instance: at,
  actor: { kind: 'human', subject },
})
const service = (subject: string, at = instance): BoundActor => ({
  instance: at,
  actor: { kind: 'service', subject },
})
const agent = (subject: string, represented: string): BoundActor => ({
  instance,
  actor: { kind: 'agent', subject, represents: { kind: 'human', subject: represented } },
})

const activeFacts = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: ['team-a'],
  contexts: [],
}
// The provider's answer as the client hands it over, interpreted by the confirmation.
function confirm(bound: BoundActor, answer: { status?: number; facts?: object; error?: object } = {}) {
  const query = actorQuery(bound, '3')
  const { status = 200, facts = activeFacts, error } = answer
  // An error beside facts contradicts itself: a refusal by the application carries the error alone.
  return confirmContextualActor(query, { status, body: { ...query, ...(error ? { error } : { facts }) } })
}

async function reference(bound: BoundActor, confirmation: ContextualConfirmation = confirm(bound)) {
  const resolved = await attribution(db, bound, confirmation)
  if (!resolved) throw new Error('Expected a confirmed attribution')
  return resolved
}
const delegatedRows = () =>
  db
    .prepare(`SELECT id, kind, name, email, role, status, affiliation, created_by, removed_at, generation,
      delegated_instance AS instance, delegated_kind AS actor_kind, delegated_subject AS subject
      FROM members WHERE kind = 'delegated' ORDER BY instance, actor_kind, subject`)
    .all()
    .then(({ results }) => results)
const count = (sql: string) => db.prepare(sql).first('n')

let artefacts = 0
// The writes publishing makes: artefact with creator and owner, first revision, its file and a grant.
async function publish(by: { memberId: string; ensure: D1PreparedStatement }, slug = `doc-${++artefacts}`) {
  const id = crypto.randomUUID()
  const now = Date.now()
  await db.batch([
    by.ensure,
    db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
        updated_at, owner_id) VALUES (?1, ?2, ?2, 'private', 1, ?3, ?4, ?4, ?3)`)
      .bind(id, slug, by.memberId, now),
    db
      .prepare('INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES (?, 1, ?, ?)')
      .bind(id, by.memberId, now),
    db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?, 1, 'index.html', 'synthetic-sha', 1, 'text/html')`)
      .bind(id),
    db
      .prepare(`INSERT INTO groups (id, slug, name, affiliation, created_at) VALUES (?1, ?1, 'Team', 'internal', ?2)
        ON CONFLICT DO NOTHING`)
      .bind('team-a', now),
    db
      .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
        VALUES (?, 'team-a', 'reader', ?, ?)`)
      .bind(id, by.memberId, now),
  ])
  return id
}
const written = (id: string) =>
  db
    .prepare(`SELECT a.created_by, a.owner_id, r.created_by AS revision_by, g.granted_by
      FROM artefacts a JOIN revisions r ON r.artefact_id = a.id JOIN artefact_grants g ON g.artefact_id = a.id
      WHERE a.id = ?`)
    .bind(id)
    .first()
const insertLocal = (id: string, role = 'admin') =>
  db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES (?, 'human', 'Synthetic person', ?, 'active', 1)`)
    .bind(id, role)

describe('delegated attribution references', () => {
  it('creates one reference for a first-time human and a service, with no local authority', async () => {
    const person = await reference(human('user-1001'))
    const job = await reference(service('svc-reports'))
    await publish(person)
    await publish(job)
    expect(await delegatedRows()).toEqual(
      [
        [person.memberId, 'human', 'user-1001'],
        [job.memberId, 'service', 'svc-reports'],
      ].map(([id, actorKind, subject]) => ({
        id,
        kind: 'delegated',
        name: subject,
        email: null,
        role: null,
        status: null,
        affiliation: null,
        created_by: null,
        removed_at: null,
        generation: 0,
        instance,
        actor_kind: actorKind,
        subject,
      })),
    )
    for (const sql of [
      'SELECT COUNT(*) AS n FROM identities',
      'SELECT COUNT(*) AS n FROM sessions',
      'SELECT COUNT(*) AS n FROM api_tokens',
      'SELECT COUNT(*) AS n FROM group_members',
      'SELECT COUNT(*) AS n FROM invites',
      'SELECT COUNT(*) AS n FROM audit_log',
    ])
      expect(await count(sql)).toBe(0)
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  })

  it('records creator, owner, revision and grant with the reference and reuses it', async () => {
    const first = await reference(human('user-1001'))
    const again = await reference(human('user-1001'))
    expect(again.memberId).toBe(first.memberId)
    const expected = {
      created_by: first.memberId,
      owner_id: first.memberId,
      revision_by: first.memberId,
      granted_by: first.memberId,
    }
    expect(await written(await publish(first))).toEqual(expected)
    expect(await written(await publish(again))).toEqual(expected)
    expect(await delegatedRows()).toHaveLength(1)
  })

  it('converges concurrent first uses on one reference', async () => {
    const bound = human('user-2002')
    const uses = await Promise.all(Array.from({ length: 8 }, () => reference(bound)))
    const ids = await Promise.all(uses.map((use) => publish(use)))
    expect(new Set(uses.map(({ memberId }) => memberId)).size).toBe(1)
    expect(await delegatedRows()).toHaveLength(1)
    for (const id of ids) expect((await written(id))?.owner_id).toBe(uses[0]?.memberId)
  })

  it('keys references by instance, kind and subject, apart from local identities', async () => {
    const local = crypto.randomUUID()
    await db.batch([
      insertLocal(local),
      db
        .prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
          VALUES ('oidc', 'shared-ref', ?, 'shared@example.test', 1, 1)`)
        .bind(local),
    ])
    const localBefore = await db.prepare('SELECT * FROM members WHERE id = ?').bind(local).first()
    const references = [
      await reference(human('shared-ref')),
      await reference(service('shared-ref')),
      await reference(human('shared-ref', 'forge-other')),
      await reference(service('shared-ref', 'forge-other')),
    ]
    for (const owner of references) {
      const id = await publish(owner)
      expect(await written(id)).toEqual({
        created_by: owner.memberId,
        owner_id: owner.memberId,
        revision_by: owner.memberId,
        granted_by: owner.memberId,
      })
    }
    expect(await delegatedRows()).toMatchObject([
      { id: references[0]?.memberId, instance: 'forge-example', actor_kind: 'human', subject: 'shared-ref' },
      {
        id: references[1]?.memberId,
        instance: 'forge-example',
        actor_kind: 'service',
        subject: 'shared-ref',
      },
      { id: references[2]?.memberId, instance: 'forge-other', actor_kind: 'human', subject: 'shared-ref' },
      { id: references[3]?.memberId, instance: 'forge-other', actor_kind: 'service', subject: 'shared-ref' },
    ])
    expect(new Set([...references.map(({ memberId }) => memberId), local]).size).toBe(5)
    expect(await db.prepare('SELECT * FROM members WHERE id = ?').bind(local).first()).toEqual(localBefore)
    expect(await count('SELECT COUNT(*) AS n FROM identities')).toBe(1)
  })

  it('provisions nothing for a refused or unavailable confirmation', async () => {
    const bound = human('user-3003')
    const admin = { ...activeFacts, administration: { global: true, scopes: [] } }
    const outcomes = [
      confirmContextualActor(actorQuery(bound, '3'), { failure: true }),
      confirm(bound, { status: 503 }),
      confirm(bound, { status: 403, error: { class: 'identity_mismatch' } }),
      confirm(bound, { facts: { ...activeFacts, status: 'inactive' } }),
      confirm(service('svc-admin'), { facts: admin }),
    ]
    expect(outcomes.map(({ outcome }) => outcome)).toEqual([
      'unavailable',
      'unavailable',
      'refused',
      'refused',
      'refused',
    ])
    for (const outcome of outcomes) expect(await attribution(db, bound, outcome)).toBeNull()
    expect(await attribution(db, service('svc-admin'), outcomes[4] as ContextualConfirmation)).toBeNull()
    expect(await delegatedRows()).toEqual([])
  })

  it('leaves no reference and no write behind when the write fails', async () => {
    await publish(await reference(human('user-1001')), 'taken')
    await expect(publish(await reference(human('user-4004')), 'taken')).rejects.toThrow()
    expect((await delegatedRows()).map(({ subject }) => subject)).toEqual(['user-1001'])
    expect(await count('SELECT COUNT(*) AS n FROM artefacts')).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM revisions')).toBe(1)
  })

  it('refuses an ID taken by a local row instead of attributing the write to it', async () => {
    const { memberId, ensure } = await reference(human('user-5005'))
    await insertLocal(memberId).run()
    await expect(publish({ memberId, ensure })).rejects.toThrow()
    expect(await delegatedRows()).toEqual([])
    expect(await count('SELECT COUNT(*) AS n FROM artefacts')).toBe(0)
  })

  it('attributes agents to the represented human and keeps their own subject for audit', async () => {
    const [one, two] = [agent('agent-a', 'user-1001'), agent('agent-b', 'user-1001')]
    const [viaOne, viaTwo, direct] = await Promise.all([
      reference(one),
      reference(two),
      reference(human('user-1001')),
    ])
    expect(new Set([viaOne.memberId, viaTwo.memberId, direct.memberId]).size).toBe(1)
    expect((await written(await publish(viaOne)))?.owner_id).toBe(direct.memberId)
    expect(auditAttribution(one)).toEqual({
      subject: { instance, subject: 'agent-a', represents: 'user-1001' },
      kind: 'agent',
    })
    expect(await delegatedRows()).toMatchObject([{ actor_kind: 'human', subject: 'user-1001' }])
  })

  it('keeps ownership when the agent credential is revoked', async () => {
    const holder = crypto.randomUUID()
    await db.batch([
      insertLocal(holder, 'publisher'),
      db
        .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
          VALUES ('oidc', 'user-1001', ?, 1, 1)`)
        .bind(holder),
    ])
    const now = Date.now()
    const token = await createOwnToken(db, { id: holder, generation: 0 }, 'Assistant', now)
    const credential = token && (await useApiToken(db, token, now))
    if (!credential) throw new Error('Expected a live token')
    const owner = await reference(agent(credential.tokenId, 'user-1001'))
    const id = await publish(owner)
    expect(await revokeOwnToken(db, holder, credential.tokenId, now + 1)).toBe(true)
    expect(await written(id)).toMatchObject({ created_by: owner.memberId, owner_id: owner.memberId })
    expect((await reference(agent('agent-next', 'user-1001'))).memberId).toBe(owner.memberId)
    expect(owner.memberId).not.toBe(holder)
  })

  it('keeps a service reference across key rotation', async () => {
    const keys = await Promise.all(
      ['k1', 'k2'].map(async (kid) => ({ kid, ...(await generateKeyPair('ES256')) })),
    )
    const jwks = createLocalJWKSet({
      keys: await Promise.all(
        keys.map(async ({ kid, publicKey }) => ({ ...(await exportJWK(publicKey)), kid })),
      ),
    })
    const expected = { issuer: 'https://id.example', audience: 'https://manage.example/mcp', now: Date.now() }
    const subjects = await Promise.all(
      keys.map(async ({ kid, privateKey }) => {
        const token = await new SignJWT({})
          .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid })
          .setIssuer(expected.issuer)
          .setAudience(expected.audience)
          .setSubject('svc-reports')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
        return (await verifyServiceToken(token, jwks, expected))?.subject
      }),
    )
    expect(subjects).toEqual(['svc-reports', 'svc-reports'])
    const before = await reference(service(String(subjects[0])))
    const first = await publish(before)
    const after = await reference(service(String(subjects[1])))
    const second = await publish(after)
    const attributed = {
      created_by: before.memberId,
      owner_id: before.memberId,
      revision_by: before.memberId,
      granted_by: before.memberId,
    }
    expect(await written(first)).toEqual(attributed)
    expect(await written(second)).toEqual(attributed)
    expect(await delegatedRows()).toMatchObject([{ id: before.memberId, actor_kind: 'service' }])
    expect(await delegatedRows()).toHaveLength(1)
  })

  it('keeps the reference and its ownership across affiliation and inactivity', async () => {
    const bound = human('user-6006')
    const owner = await reference(bound)
    const id = await publish(owner)
    const external = await reference(
      bound,
      confirm(bound, { facts: { ...activeFacts, affiliation: 'external' } }),
    )
    expect(external.memberId).toBe(owner.memberId)
    expect(
      await attribution(db, bound, confirm(bound, { facts: { ...activeFacts, status: 'inactive' } })),
    ).toBeNull()
    expect(await written(id)).toMatchObject({ owner_id: owner.memberId })
    expect(await delegatedRows()).toHaveLength(1)
  })

  it('never lets a reference gain authority, change or disappear', async () => {
    const { memberId, ensure } = await reference(service('svc-reports'))
    await ensure.run()
    const before = await delegatedRows()
    for (const sql of [
      "UPDATE members SET role = 'admin' WHERE id = ?",
      "UPDATE members SET status = 'active' WHERE id = ?",
      "UPDATE members SET kind = 'human' WHERE id = ?",
      "UPDATE members SET delegated_subject = 'svc-other' WHERE id = ?",
      'UPDATE members SET generation = 1 WHERE id = ?',
      'DELETE FROM members WHERE id = ?',
    ])
      await expect(db.prepare(sql).bind(memberId).run()).rejects.toThrow()
    const local = crypto.randomUUID()
    await insertLocal(local, 'viewer').run()
    await expect(
      db
        .prepare(`UPDATE members SET kind = 'delegated', role = NULL, status = NULL, affiliation = NULL,
          delegated_instance = ?, delegated_kind = 'human', delegated_subject = 'user-1001' WHERE id = ?`)
        .bind(instance, local)
        .run(),
    ).rejects.toThrow()
    const insert = `INSERT INTO members (id, kind, name, role, status, affiliation, delegated_instance,
      delegated_kind, delegated_subject, created_at) VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?7, ?6, ?8, 1)`
    for (const values of [
      ['x', 'delegated', 'viewer', null, null, 'human', 'i', 'x'],
      ['y', 'delegated', null, 'active', null, 'human', 'i', 'y'],
      ['z', 'delegated', null, null, 'internal', 'service', 'i', 'z'],
      ['w', 'delegated', null, null, null, 'bot', 'i', 'w'],
      ['u', 'delegated', null, null, null, null, 'i', 'u'],
      ['t', 'delegated', null, null, null, 'human', null, 't'],
      ['s', 'delegated', null, null, null, 'human', 'i', null],
      ['r', 'delegated', null, null, null, 'human', '', 'r'],
      ['v', 'human', 'viewer', 'active', 'internal', 'human', 'i', 'v'],
    ])
      await expect(
        db
          .prepare(insert)
          .bind(...values)
          .run(),
      ).rejects.toThrow()
    expect(await delegatedRows()).toEqual(before)
  })

  it('lets the previous owner default fill a reference', async () => {
    const { memberId, ensure } = await reference(human('user-7007'))
    await db.batch([
      ensure,
      db
        .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
          updated_at) VALUES ('legacy-write', 'legacy', 'Legacy', 'private', 0, ?, 1, 1)`)
        .bind(memberId),
    ])
    expect(
      await db.prepare("SELECT owner_id FROM artefacts WHERE id = 'legacy-write'").first('owner_id'),
    ).toBe(memberId)
  })
})
