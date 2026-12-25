import { describe, expect, it } from 'vitest'
import { configuration } from '../src/config'
import { type Actor, projectDelegatedActor } from '../src/core/actor-projection'
import { useApiToken } from '../src/core/admin'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { McpCredentialRevoked, mcpDatabase } from '../src/core/mcp-authority'
import { createOwnToken } from '../src/core/own-tokens'
import { commitRevision, revisionCommitConflict } from '../src/core/revision-commit'
import {
  artefact,
  bound,
  confirmation,
  db,
  delegated,
  grantLocal,
  grantReference,
  localGroup,
  localMember,
  seedFounder,
} from './actor-projection-helpers'
import { attached, contextualActor } from './contextual-documents'
import { configuredEnv, setupStorage } from './http'

setupStorage()

const environment = configuredEnv()
const config = configuration(environment)
if (!config) throw new Error('Expected configuration')
const core = (database: D1Database = db) => ({ env: { ...environment, DB: database }, config })
const slugs = (page: { artefacts: { slug: string }[] }) => page.artefacts.map(({ slug }) => slug)

function publication(id: string, slug: string, current: number) {
  return {
    id,
    slug,
    current,
    action: 'artefact.publish' as const,
    mode: 'replace' as const,
    carry: [],
    newFiles: [{ path: 'index.html', size: 1, type: 'text/html', sha256: '0'.repeat(64) }],
    uploaded: [],
  }
}
const count = (sql: string) => db.prepare(sql).first<number>('n')

describe('catalogue from the page facts', () => {
  it('classifies and counts only the grants of the actor’s source', async () => {
    await seedFounder()
    const member = await localMember('member')
    await localGroup('grp-local', [member.id])
    const actor = await delegated('user-1', { groups: ['grp-1'] })
    const byReference = await artefact({ slug: 'by-reference' })
    await grantReference(byReference, 'grp-1', 'reader')
    const foreign = await artefact({ slug: 'foreign', internal: 'reader' })
    await grantReference(foreign, 'grp-1', 'reader', 'internal', 'forge-other')
    const local = await artefact({ slug: 'local', internal: 'reader' })
    await grantLocal(local, 'grp-local', 'reader')
    await grantReference(await artefact({ slug: 'hidden' }), 'grp-1', 'reader', 'internal', 'forge-other')

    const groups = await searchArtefacts(core(), actor, new URLSearchParams(), 'groups')
    expect(slugs(groups)).toEqual(['by-reference'])
    expect(slugs(await searchArtefacts(core(), actor, new URLSearchParams(), 'internal'))).toEqual([
      'local',
      'foreign',
    ])
    expect(await catalogueCounts(core(), actor)).toMatchObject({ all: 3, groups: 1, internal: 2 })
    expect(slugs(await searchArtefacts(core(), member, new URLSearchParams(), 'groups'))).toEqual(['local'])
    // The group filter follows the same source: references of the instance, or local groups.
    const filtered = async (reader: Actor, group: string) =>
      slugs(await searchArtefacts(core(), reader, new URLSearchParams({ group })))
    expect(await filtered(actor, 'grp-1')).toEqual(['by-reference'])
    expect(await filtered(actor, 'grp-local')).toEqual([])
    expect(await filtered(member, 'grp-local')).toEqual(['local'])
    expect(await filtered(member, 'grp-1')).toEqual([])
    expect(await catalogueCounts(core(), member)).toMatchObject({ all: 2, groups: 1, internal: 1 })
  })

  it('restarts pagination when authority changes, not for order or duplicate groups', async () => {
    await seedFounder()
    for (let at = 1; at <= 60; at++) await grantReference(await artefact({ at }), 'grp-a', 'reader')
    const first = await searchArtefacts(
      core(),
      await delegated('user-1', { groups: ['grp-a', 'grp-b'] }),
      new URLSearchParams(),
    )
    expect(first.artefacts).toHaveLength(50)
    const next = async (facts: Parameters<typeof delegated>[1]) =>
      searchArtefacts(
        core(),
        await delegated('user-1', facts),
        new URLSearchParams(),
        undefined,
        first.nextCursor,
      )
    const same = await next({ groups: ['grp-b', 'grp-a', 'grp-a'] })
    expect(same).toMatchObject({ changed: false, continued: true })
    expect(same.artefacts).toHaveLength(10)
    for (const facts of [
      { groups: ['grp-a'] },
      { groups: ['grp-a', 'grp-b'], administration: { global: true, scopes: [] } },
      { groups: ['grp-a', 'grp-b'], affiliation: 'external' as const },
    ])
      expect(await next(facts)).toMatchObject({ changed: true, artefacts: [] })
  })
})

describe('publication guards from the operation facts', () => {
  it('creates with the reference in one batch, and refuses without writing', async () => {
    await seedFounder()
    const creator = bound('user-1')
    const actor = await projectDelegatedActor(db, creator, confirmation(creator))
    if (!actor) throw new Error('Expected an actor')
    const id = crypto.randomUUID()
    expect(await commitRevision(core(), actor, publication(id, 'created', 0))).toMatchObject({ revision: 1 })
    expect(
      await db.prepare('SELECT owner_id, created_by FROM artefacts WHERE id = ?').bind(id).first(),
    ).toEqual({
      owner_id: actor.id,
      created_by: actor.id,
    })
    const guest = bound('guest-1')
    const external = await projectDelegatedActor(db, guest, confirmation(guest, { affiliation: 'external' }))
    if (!external) throw new Error('Expected an actor')
    await expect(
      commitRevision(core(), external, publication(crypto.randomUUID(), 'refused', 0)),
    ).rejects.toThrow()
    expect(await count("SELECT COUNT(*) AS n FROM members WHERE kind = 'delegated'")).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM artefacts')).toBe(1)
  })

  it('publishes on a current group and refuses once the facts drop it', async () => {
    await seedFounder()
    // A stale local admin row for the same person never stands in for the facts.
    await localMember('user-1', { role: 'admin' })
    const id = await artefact({ slug: 'team-doc' })
    await grantReference(id, 'grp-1', 'editor')
    const editor = await delegated('user-1', { groups: ['grp-1'] })
    expect(await commitRevision(core(), editor, publication(id, 'team-doc', 1))).toMatchObject({
      revision: 2,
    })
    const error = await commitRevision(
      core(),
      await delegated('user-1'),
      publication(id, 'team-doc', 2),
    ).catch((caught: unknown) => caught)
    expect(revisionCommitConflict(error)).toBe(true)
    const audience = { internalAccess: null, groupsJson: '[]', visibility: null }
    await expect(
      commitRevision(core(), editor, { ...publication(id, 'team-doc', 2), audience }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await count('SELECT COUNT(*) AS n FROM revisions')).toBe(1)
  })

  it('keeps local credential revocation, not a stale local status, behind a live credential', async () => {
    await seedFounder()
    const holder = await localMember('holder')
    const now = Date.now()
    const token = await createOwnToken(db, { id: holder.id, generation: 1 }, 'Assistant', now)
    const credential = token && (await useApiToken(db, token, now))
    if (!credential) throw new Error('Expected a live token')
    const id = await artefact({ slug: 'kept', internal: 'editor' })
    await db.prepare("UPDATE members SET status = 'pending' WHERE id = ?").bind(holder.id).run()
    const person = bound('user-1')
    const standalone = mcpDatabase(db, credential)
    const actor = await projectDelegatedActor(standalone, person, confirmation(person))
    if (!actor) throw new Error('Expected an actor')
    await expect(commitRevision(core(standalone), actor, publication(id, 'kept', 1))).rejects.toBeInstanceOf(
      McpCredentialRevoked,
    )
    const delegatedDb = mcpDatabase(db, credential, true)
    const confirmed = await projectDelegatedActor(delegatedDb, person, confirmation(person))
    if (!confirmed) throw new Error('Expected an actor')
    expect(await commitRevision(core(delegatedDb), confirmed, publication(id, 'kept', 1))).toMatchObject({
      revision: 2,
    })
    // Revocation still fences the delegated guard.
    await db
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?')
      .bind(now + 1, credential.tokenId)
      .run()
    await expect(
      commitRevision(core(delegatedDb), confirmed, publication(id, 'kept', 2)),
    ).rejects.toBeInstanceOf(McpCredentialRevoked)
    expect(await count('SELECT COUNT(*) AS n FROM revisions')).toBe(1)
  })
})

// Every statement a core function sends, with its bindings.
function recorder() {
  const calls: { sql: string; args: unknown[] }[] = []
  const database = new Proxy(db, {
    get(target, key) {
      if (key !== 'prepare') return Reflect.get(target, key).bind(target)
      return (sql: string) => {
        const statement = target.prepare(sql)
        return new Proxy(statement, {
          get(prepared, method) {
            if (method !== 'bind') return Reflect.get(prepared, method).bind(prepared)
            return (...args: unknown[]) => {
              calls.push({ sql, args })
              return prepared.bind(...args)
            }
          },
        })
      }
    },
  })
  return { database, calls }
}
type Step = { id: number; parent: number; detail: string }
async function plans(calls: { sql: string; args: unknown[] }[]) {
  const results = await db.batch(
    calls.map(({ sql, args }) => db.prepare('EXPLAIN QUERY PLAN '.concat(sql)).bind(...args)),
  )
  return results.map(({ results: steps }) => steps as Step[])
}

describe('plans and a bounded sparse catalogue', () => {
  it('builds the membership list once per statement and seeks grants per candidate', async () => {
    await seedFounder()
    const member = await localMember('member')
    const groups = Array.from({ length: 500 }, (_, index) => `grp-${String(index).padStart(3, '0')}`)
    // 2,000 documents; one in a hundred is granted to one of the actor's 500 groups, the others to
    // groups outside them, in both sources.
    await db.batch([
      db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
        INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at,
          owner_id, internal_access)
        SELECT printf('a%04d', i), printf('doc-%04d', i), 'Doc', 'private', 1, 'founder', i, i, 'founder', 'none'
        FROM n`),
      db
        .prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at, status)
        SELECT value, value, value, 'internal', 'founder', 1, 'active' FROM json_each(?)`)
        .bind(JSON.stringify(groups)),
      db.prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at, status)
        VALUES ('outside', 'outside', 'Outside', 'internal', 'founder', 1, 'active')`),
      db
        .prepare(`INSERT INTO group_members (group_id, member_id, added_at)
        SELECT value, 'member', 1 FROM json_each(?)`)
        .bind(JSON.stringify(groups)),
      db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
        SELECT id, CASE WHEN rowid % 100 = 0 THEN printf('grp-%03d', rowid % 500) ELSE 'outside' END,
          'editor', 'founder', 1 FROM artefacts`),
      db.prepare(`INSERT INTO artefact_grants (artefact_id, access, granted_by, granted_at, delegated_instance,
          delegated_group, delegated_affiliation)
        SELECT id, 'editor', 'founder', 1, 'forge-example',
          CASE WHEN rowid % 100 = 0 THEN printf('grp-%03d', rowid % 500) ELSE 'outside' END, 'internal'
        FROM artefacts`),
    ])
    const actor = await delegated('user-1', { groups: [...groups].reverse() })
    const contexts = Array.from({ length: 100 }, (_, index) =>
      attached(`ctx-${index}`, { receive_internal: true }),
    )
    const contextual = await contextualActor('user-2', { groups, contexts }, 'forge-example')
    const timings: number[] = []
    const recorded: Step[][][] = []
    for (const [index, reader] of ([member, actor, contextual] as Actor[]).entries()) {
      const { database, calls } = recorder()
      const start = performance.now()
      const page = await searchArtefacts(core(database), reader, new URLSearchParams())
      timings.push(performance.now() - start)
      expect(page.artefacts).toHaveLength(20)
      await commitRevision(core(database), reader, publication('a0100', 'doc-0100', index + 1))
      recorded.push(await plans(calls.filter(({ sql }) => /artefact_grants/.test(sql))))
    }
    const [standalone = [], ...projected] = recorded
    for (const plans of projected) expect(plans.length).toBe(standalone.length)
    for (const steps of projected.flat()) {
      const byId = new Map(steps.map((step) => [step.id, step]))
      const lists = steps.filter(({ detail }) => detail.includes('json_each'))
      expect(lists.length).toBeGreaterThan(0)
      // json_each is read only to build an uncorrelated list, never per grant or candidate.
      for (const scan of lists) expect(byId.get(scan.parent)?.detail).toMatch(/^LIST SUBQUERY/)
      expect(
        steps.some(({ detail }) => /SEARCH ag USING .*\(artefact_id=\? AND group_id=\?\)/.test(detail)),
      ).toBe(true)
      expect(steps.some(({ detail }) => /SCAN ag\b/.test(detail))).toBe(false)
    }
    // Every source seeks the same candidates: only the grant source differs.
    const candidates = (steps: Step[][]) =>
      steps.map((plan) => plan.map(({ detail }) => detail).filter((detail) => /\b(a|f) USING/.test(detail)))
    for (const plans of projected) expect(candidates(plans)).toEqual(candidates(standalone))
    expect(Math.max(...timings)).toBeLessThan(1000)
  })
})
