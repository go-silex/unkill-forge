import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { actorQuery, confirmContextualActor } from '../src/core/actor-confirmation'
import { accessRankSql } from '../src/core/artefact-access'
import { ArtefactError } from '../src/core/artefact-error'
import { groupGrantsSql, prepareAudience, replaceGroupGrants } from '../src/core/artefact-grants'
import { attribution } from '../src/core/attribution'
import { catalogueCounts } from '../src/core/catalogue'
import {
  checkDelegatedGrantWrite,
  type DelegatedGrant,
  delegatedGrantsSql,
  parseDelegatedGrants,
  prepareDelegatedGrants,
  removeDelegatedGrants,
  upsertDelegatedGrants,
} from '../src/core/delegated-grants'
import type { BoundActor } from '../src/core/delegated-identity'
import { configuredEnv, setupStorage } from './http'

setupStorage()

const db = (env as typeof env & { DB: D1Database }).DB
const instance = 'forge-example'

async function seed() {
  await db.batch(
    [
      `INSERT INTO members (id, kind, name, email, role, status, created_at, affiliation)
        VALUES ('admin', 'human', 'Admin', 'admin@example.test', 'admin', 'active', 1, 'internal'),
          ('member', 'human', 'Member', 'member@example.test', 'publisher', 'active', 1, 'internal')`,
      `INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at,
        owner_id, internal_access)
        VALUES ('doc', 'doc', 'Doc', 'private', 1, 'member', 1, 1, 'member', 'none'),
          ('other', 'other', 'Other', 'private', 1, 'member', 1, 1, 'member', 'none')`,
      // A local group whose ID equals an application reference used below.
      `INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
        VALUES ('grp-1', 'local', 'Local', 'internal', 'admin', 1)`,
      `INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES ('grp-1', 'member', 'admin', 1)`,
    ].map((sql) => db.prepare(sql)),
  )
}

const readSql = 'SELECT '.concat(delegatedGrantsSql('a', '?2'), ' AS grants FROM artefacts a WHERE a.id = ?1')
const read = async (artefact = 'doc', at = instance) =>
  parseDelegatedGrants((await db.prepare(readSql).bind(artefact, at).first<string>('grants')) ?? '[]')
const rows = () =>
  db
    .prepare(`SELECT artefact_id, group_id, access, granted_by, granted_at, delegated_instance, delegated_group,
        delegated_affiliation FROM artefact_grants ORDER BY artefact_id, delegated_instance, delegated_group, group_id`)
    .all()
    .then(({ results }) => results)
const upsert = (grants: DelegatedGrant[], { id = 'doc', actorId = 'admin', now = 1, at = instance } = {}) =>
  upsertDelegatedGrants(db, { id, actorId, now }, at, prepareDelegatedGrants(grants)).run()
// The error a failed write maps to.
const failure = (write: Promise<unknown>) =>
  write.then(
    () => {
      throw new Error('Expected the write to fail')
    },
    (error: unknown) => {
      try {
        checkDelegatedGrantWrite(error)
      } catch (mapped) {
        return mapped
      }
      return error
    },
  )

it('creates, reads, updates and removes grants by reference, attributed to a delegated grantor', async () => {
  await seed()
  const bound: BoundActor = { instance, actor: { kind: 'human', subject: 'user-1' } }
  const query = actorQuery(bound, '3')
  const confirmation = confirmContextualActor(query, {
    status: 200,
    body: {
      ...query,
      facts: {
        status: 'active',
        affiliation: 'internal',
        administration: { global: false, scopes: [] },
        groups: [],
        contexts: [],
      },
    },
  })
  const grantor = await attribution(db, bound, confirmation)
  if (!grantor) throw new Error('Expected a confirmed attribution')
  const prepared = prepareDelegatedGrants([
    { reference: 'grp-2', affiliation: 'external', access: 'reader' },
    { reference: 'grp-1', affiliation: 'internal', access: 'editor' },
  ])
  await db.batch([
    grantor.ensure,
    upsertDelegatedGrants(db, { id: 'doc', actorId: grantor.memberId, now: 5 }, instance, prepared),
  ])
  expect(await read()).toEqual([
    { reference: 'grp-1', affiliation: 'internal', access: 'editor' },
    { reference: 'grp-2', affiliation: 'external', access: 'reader' },
  ])

  // One grant per reference: an unchanged role keeps its grantor and time, a new role takes both.
  await upsert([{ reference: 'grp-2', affiliation: 'external', access: 'reader' }], {
    actorId: 'member',
    now: 6,
  })
  await upsert([{ reference: 'grp-1', affiliation: 'internal', access: 'manager' }], {
    actorId: 'member',
    now: 7,
  })
  expect(
    (await rows()).map(({ delegated_group, access, granted_by, granted_at }) => ({
      delegated_group,
      access,
      granted_by,
      granted_at,
    })),
  ).toEqual([
    { delegated_group: 'grp-1', access: 'manager', granted_by: 'member', granted_at: 7 },
    { delegated_group: 'grp-2', access: 'reader', granted_by: grantor.memberId, granted_at: 5 },
  ])

  await removeDelegatedGrants(db, 'doc', instance, ['grp-2', 'unknown']).run()
  expect(await read()).toEqual([{ reference: 'grp-1', affiliation: 'internal', access: 'manager' }])
})

it('rejects invalid, duplicate, external above Reader, changed-affiliation and excess grants without writing', async () => {
  await seed()
  for (const grants of [
    [
      { reference: 'grp-1', affiliation: 'internal', access: 'reader' },
      { reference: 'grp-1', affiliation: 'internal', access: 'editor' },
    ],
    [{ reference: '', affiliation: 'internal', access: 'reader' }],
    [{ reference: 'x'.repeat(257), affiliation: 'internal', access: 'reader' }],
    [{ reference: 'grp-1', affiliation: 'external', access: 'editor' }],
    [{ reference: 'grp-1', affiliation: 'partner', access: 'reader' }],
    [{ reference: 'grp-1', affiliation: 'internal', access: 'owner' }],
    Array.from({ length: 51 }, (_, i) => ({
      reference: `g-${i}`,
      affiliation: 'internal',
      access: 'reader',
    })),
  ])
    expect(() => prepareDelegatedGrants(grants as DelegatedGrant[])).toThrow(ArtefactError)

  // The table enforces the same shape on any write: an affiliation, an instance, a reference, Reader
  // at most for an external group, and never both a local group and a reference.
  const insert = `INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at,
    delegated_instance, delegated_group, delegated_affiliation) VALUES ('doc', ?1, ?2, 'admin', 1, ?3, ?4, ?5)`
  for (const values of [
    [null, 'reader', instance, 'grp-1', null],
    [null, 'editor', instance, 'grp-1', 'external'],
    [null, 'reader', null, 'grp-1', 'internal'],
    [null, 'reader', '', 'grp-1', 'internal'],
    [null, 'reader', instance, '', 'internal'],
    ['grp-1', 'reader', instance, 'grp-1', 'internal'],
  ])
    await expect(
      db
        .prepare(insert)
        .bind(...values)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/)

  // A reference keeps its affiliation on this artefact and on any other.
  await upsert([{ reference: 'grp-1', affiliation: 'internal', access: 'editor' }])
  for (const id of ['doc', 'other']) {
    const error = await failure(
      upsert([{ reference: 'grp-1', affiliation: 'external', access: 'reader' }], { id }),
    )
    expect(error).toEqual(new ArtefactError('invalid_input', 'A group reference cannot change affiliation'))
  }

  // At most 50 per artefact, however they accumulate; a failing write changes nothing.
  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      reference: `g-${from + i}`,
      affiliation: 'internal' as const,
      access: 'reader' as const,
    }))
  await upsert(many(0, 48))
  const before = await rows()
  const error = await failure(upsert(many(48, 2)))
  expect(error).toEqual(new ArtefactError('invalid_input', 'An artefact can have at most 50 group grants'))
  expect(await rows()).toEqual(before)
  await upsert([{ reference: 'grp-1', affiliation: 'internal', access: 'reader' }])
  await upsert(many(48, 1))
  expect(await read()).toHaveLength(50)
  expect(await read('other')).toEqual([])
})

it('keeps local groups and references apart, per instance, through deletion, archiving and recreation', async () => {
  await seed()
  await db
    .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      VALUES ('doc', 'grp-1', 'reader', 'admin', 1), ('other', 'grp-1', 'reader', 'admin', 1)`)
    .run()
  await upsert([{ reference: 'grp-1', affiliation: 'internal', access: 'editor' }])
  await upsert([{ reference: 'grp-1', affiliation: 'external', access: 'reader' }], { at: 'forge-other' })
  await upsert([{ reference: 'grp-1', affiliation: 'internal', access: 'manager' }], { id: 'other' })

  // Equal values never cross-match: each side sees only its own grants, and a reference confers no
  // right, so the local group's member keeps the local Reader grant only.
  expect(await read()).toEqual([{ reference: 'grp-1', affiliation: 'internal', access: 'editor' }])
  expect(await read('doc', 'forge-other')).toEqual([
    { reference: 'grp-1', affiliation: 'external', access: 'reader' },
  ])
  const localSql = 'SELECT '.concat(groupGrantsSql('a'), " AS g FROM artefacts a WHERE id = 'doc'")
  expect(JSON.parse((await db.prepare(localSql).first<string>('g')) ?? '')).toEqual([
    expect.objectContaining({ group: 'local', access: 'reader' }),
  ])
  const rankSql = 'SELECT '.concat(accessRankSql('a', '?1'), ' AS rank FROM artefacts a WHERE id = ?2')
  const rank = (memberId: string, id = 'doc') => db.prepare(rankSql).bind(memberId, id).first('rank')
  expect(await rank('member', 'doc')).toBe(3)
  await db.prepare("UPDATE artefacts SET owner_id = 'admin' WHERE id IN ('doc', 'other')").run()
  expect(await rank('member', 'doc')).toBe(1)

  // A local audience edit, even an empty one, never removes references; removing a reference never
  // removes the local grant nor another instance's.
  await db.batch(
    replaceGroupGrants(
      db,
      { id: 'doc', actorId: 'admin', now: 2 },
      prepareAudience({ groups: [] }).groupsJson ?? '[]',
    ),
  )
  expect(await rank('member', 'doc')).toBe(0)
  // The standalone catalogue classifies by local groups: references of any instance leave 'doc' private.
  const environment = configuredEnv()
  const config = configuration(environment)
  const owner = await db
    .prepare("SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = 'admin'")
    .first<Member>()
  if (!config || !owner) throw new Error('Expected configuration and owner')
  expect(await catalogueCounts({ env: environment, config }, owner)).toEqual(
    expect.objectContaining({ all: 2, private: 1, groups: 1 }),
  )
  await removeDelegatedGrants(db, 'other', instance, ['grp-1']).run()
  expect(await rows()).toEqual([
    expect.objectContaining({ artefact_id: 'doc', group_id: null, delegated_instance: 'forge-example' }),
    expect.objectContaining({ artefact_id: 'doc', group_id: null, delegated_instance: 'forge-other' }),
    expect.objectContaining({ artefact_id: 'other', group_id: 'grp-1', delegated_instance: null }),
  ])

  // Archiving or deleting the local group leaves the references in place.
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'grp-1'").run()
  await db.prepare("DELETE FROM groups WHERE id = 'grp-1'").run()
  expect((await rows()).map(({ group_id }) => group_id)).toEqual([null, null])
  expect(await read()).toEqual([{ reference: 'grp-1', affiliation: 'internal', access: 'editor' }])

  // A recreated application group has a new reference: it inherits nothing and may differ.
  await upsert([{ reference: 'grp-1-new', affiliation: 'external', access: 'reader' }])
  expect(await read()).toEqual([
    { reference: 'grp-1', affiliation: 'internal', access: 'editor' },
    { reference: 'grp-1-new', affiliation: 'external', access: 'reader' },
  ])

  // Only the role and grantor change in place; the recipient and shape never do.
  for (const sql of [
    "UPDATE artefact_grants SET delegated_group = 'grp-9' WHERE delegated_group = 'grp-1'",
    "UPDATE artefact_grants SET delegated_affiliation = 'external' WHERE delegated_group = 'grp-1'",
    "UPDATE artefact_grants SET delegated_instance = 'forge-third' WHERE delegated_group = 'grp-1'",
  ])
    await expect(db.prepare(sql).run()).rejects.toThrow('Delegated grant recipients are immutable')
  await db.batch([
    db.prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
      VALUES ('grp-2', 'second', 'Second', 'internal', 'admin', 1)`),
    db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      VALUES ('doc', 'grp-2', 'reader', 'admin', 1)`),
  ])
  await expect(
    db
      .prepare(`UPDATE artefact_grants SET group_id = NULL, delegated_instance = ?1, delegated_group = 'grp-2',
        delegated_affiliation = 'internal' WHERE group_id = 'grp-2'`)
      .bind(instance)
      .run(),
  ).rejects.toThrow('Delegated grant recipients are immutable')
  await db
    .prepare(
      "UPDATE artefact_grants SET access = 'reader', granted_by = 'member' WHERE delegated_group = 'grp-1'",
    )
    .run()

  // Removing a reference in one instance leaves the equal reference of another.
  await removeDelegatedGrants(db, 'doc', 'forge-other', ['grp-1']).run()
  expect(await read('doc', 'forge-other')).toEqual([])
  expect(await read()).toContainEqual({ reference: 'grp-1', affiliation: 'internal', access: 'reader' })

  // Deleting the artefact removes every grant it has.
  await db.prepare("DELETE FROM artefacts WHERE id = 'doc'").run()
  expect(await rows()).toEqual([])
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
})
