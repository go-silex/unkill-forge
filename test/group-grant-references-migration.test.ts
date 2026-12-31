import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { checkGrantWrite, GroupGrantWriteError } from '../src/core/artefact-grants'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { catalogueFacets } from '../src/core/catalogue-facets'
import { previousPruneGroupGrantsSql, previousUpsertGroupGrantsSql } from './fixtures/previous-grant-writes'
import { configuredEnv } from './http'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const before = TEST_MIGRATIONS.filter(({ name }) => name < '0030_group_grant_references.sql')
const through = TEST_MIGRATIONS.filter(({ name }) => name <= '0030_group_grant_references.sql')
// The catalogue under test is today's: it reads this later column on both sides of the comparison.
const archive = TEST_MIGRATIONS.filter(({ name }) => name.endsWith('_artefact_archive.sql'))

const reads = [
  'SELECT * FROM members ORDER BY id',
  'SELECT * FROM artefacts ORDER BY id',
  'SELECT * FROM groups ORDER BY id',
  'SELECT * FROM group_members ORDER BY group_id, member_id',
  'SELECT * FROM group_managers',
  'SELECT * FROM group_bindings',
  'SELECT * FROM artefact_tags ORDER BY artefact_id, tag',
  'SELECT * FROM audit_log',
  'SELECT artefact_id, group_id, access, granted_by, granted_at FROM artefact_grants ORDER BY artefact_id, group_id',
]
const snapshot = async () =>
  (await db.batch(reads.map((sql) => db.prepare(sql)))).map(({ results }) => results)
const otherSchema = () =>
  db
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
      WHERE tbl_name NOT IN ('artefact_grants', 'd1_migrations') AND name NOT LIKE 'sqlite_stat%' ORDER BY name`)
    .all()
    .then(({ results }) => results)

// Synthetic standalone data: groups of each kind, members in them, tagged artefacts and grants.
const seed = [
  `INSERT INTO members (id, kind, name, email, role, status, created_at, generation, affiliation)
    VALUES ('admin', 'human', 'Admin', 'admin@example.test', 'admin', 'active', 1, 1, 'internal'),
      ('member', 'human', 'Member', 'member@example.test', 'publisher', 'active', 2, 1, 'internal'),
      ('guest', 'human', 'Guest', 'guest@example.test', 'viewer', 'active', 3, 1, 'external')`,
  `INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at, kind, status)
    VALUES ('team', 'team', 'Team', 'internal', NULL, 'admin', 1, 'team', 'active'),
      ('partners', 'partners', 'Partners', 'external', NULL, 'admin', 1, NULL, 'active'),
      ('former', 'former', 'Former', 'internal', NULL, 'admin', 1, NULL, 'archived'),
      ('synced', 'synced', 'Synced', 'internal', 'directory', NULL, 1, 'division', 'active')`,
  `INSERT INTO group_bindings (group_id, source_id, external_type, external_id, last_synced_at)
    VALUES ('synced', 'directory', 'group', 'g-1', 1)`,
  `INSERT INTO group_members (group_id, member_id, added_by, added_at)
    VALUES ('team', 'member', 'admin', 1), ('synced', 'member', NULL, 1), ('partners', 'guest', 'admin', 1)`,
  `INSERT INTO group_managers (group_id, member_id, added_by, added_at) VALUES ('team', 'member', 'admin', 1)`,
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at,
      owner_id, internal_access)
    SELECT printf('a%03d', i), printf('doc-%03d', i), printf('Doc %03d', i),
      CASE WHEN i % 10 = 0 THEN 'public' ELSE 'private' END, 1, 'admin', i, i, 'admin',
      CASE i % 3 WHEN 0 THEN 'none' WHEN 1 THEN 'reader' ELSE 'editor' END FROM n`,
  `INSERT INTO artefact_tags (artefact_id, tag)
    SELECT id, CASE WHEN rowid % 2 = 0 THEN 'client-a' ELSE 'type-b' END FROM artefacts`,
  `INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
    SELECT id, CASE rowid % 4 WHEN 0 THEN 'team' WHEN 1 THEN 'partners' WHEN 2 THEN 'former' ELSE 'synced' END,
      CASE WHEN rowid % 4 = 1 THEN 'reader' ELSE 'editor' END, 'admin', rowid FROM artefacts WHERE rowid % 5 <> 0`,
  `INSERT INTO audit_log (id, at, member_id, action, detail_json) VALUES ('audit', 1, 'admin', 'member.bootstrap', '{}')`,
]

// Every statement the catalogue sends, with its bindings, through the real core functions.
async function cataloguePlans() {
  const calls: { sql: string; args: unknown[] }[] = []
  const recording = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) => {
          const statement = target.prepare(sql)
          return new Proxy(statement, {
            get(prepared, method) {
              if (method === 'bind')
                return (...args: unknown[]) => {
                  calls.push({ sql, args })
                  return prepared.bind(...args)
                }
              const value = Reflect.get(prepared, method)
              if (typeof value !== 'function') return value
              return (...args: unknown[]) => {
                calls.push({ sql, args: [] })
                return value.apply(prepared, args)
              }
            },
          })
        }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  for (const facets of [undefined, '[{"prefix":"client-","label":{"en":"Client","fr":"Client"}}]']) {
    const environment = configuredEnv(facets ? { CATALOGUE_FACETS: facets } : {})
    const config = configuration(environment)
    if (!config) throw new Error('Expected configuration')
    const core = { env: { ...environment, DB: recording }, config }
    for (const id of ['member', 'guest']) {
      const member = await db
        .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE id = ?')
        .bind(id)
        .first<Member>()
      if (!member) throw new Error('Expected member')
      await catalogueCounts(core, member)
      await catalogueFacets(core, { actor: member, groups: null })
      for (const query of ['', 'group=team', 'tag=client-a', 'q=doc', 'group=team&tag=type-b'])
        await searchArtefacts(core, member, new URLSearchParams(query))
      for (const access of ['groups', 'internal', 'private'] as const)
        await searchArtefacts(core, member, new URLSearchParams(), access)
    }
  }
  const plans = await db.batch(
    calls.map(({ sql, args }) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args)),
  )
  return plans.map(({ results }) => (results as { detail: string }[]).map(({ detail }) => detail))
}

const integrity = async () => {
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  expect(await db.prepare('PRAGMA quick_check').first('quick_check')).toBe('ok')
}

// Plans are compared without statistics, with statistics refreshed after the upgrade, and with the
// statistics left from before it (the rebuild drops those of artefact_grants only). The only change
// allowed: the local-grant probe, a no-op while group_id was NOT NULL, bounds the same covering seek.
const grantProbe =
  'SEARCH artefact_grants USING COVERING INDEX sqlite_autoindex_artefact_grants_1 (artefact_id=?)'
const localGrantProbe = grantProbe.replace('(artefact_id=?)', '(artefact_id=? AND group_id>?)')
it.each([
  ['without statistics', false, false],
  ['with refreshed statistics', true, true],
  ['with statistics from before the upgrade', true, false],
])(
  'rebuilds grants on a populated database without changing rows, other objects or catalogue plans %s',
  async (_, analyse, refresh) => {
    await reset()
    await applyD1Migrations(db, [...before, ...archive])
    await db.batch(seed.map((sql) => db.prepare(sql)))
    if (analyse) await db.prepare('ANALYZE').run()
    const rows = await snapshot()
    const objects = await otherSchema()
    const plans = await cataloguePlans()
    expect(plans.some((plan) => plan.some((step) => step.includes('artefact_grants')))).toBe(true)

    await applyD1Migrations(db, through)
    expect(await snapshot()).toEqual(rows)
    expect(await otherSchema()).toEqual(objects)
    await integrity()
    if (refresh) await db.prepare('ANALYZE').run()
    expect(await cataloguePlans()).toEqual(
      plans.map((plan) => plan.map((step) => (step === grantProbe ? localGrantProbe : step))),
    )
    expect(
      await db.prepare('SELECT COUNT(*) AS n FROM artefact_grants WHERE group_id IS NULL').first('n'),
    ).toBe(0)
  },
)

it('keeps the previous Worker’s grant writes, conflict target and errors on fresh and upgraded schemas', async () => {
  for (const migrations of [TEST_MIGRATIONS, 'upgrade'] as const) {
    await reset()
    if (migrations === 'upgrade') {
      await applyD1Migrations(db, before)
      await db.batch(seed.map((sql) => db.prepare(sql)))
      await applyD1Migrations(db, TEST_MIGRATIONS)
    } else {
      await applyD1Migrations(db, migrations)
      await db.batch(seed.map((sql) => db.prepare(sql)))
    }
    const write = (groups: object[], at: number) => [
      db.prepare(previousUpsertGroupGrantsSql).bind('a001', JSON.stringify(groups), 'member', at),
      db.prepare(previousPruneGroupGrantsSql).bind('a001', JSON.stringify(groups)),
    ]
    const grants = () =>
      db
        .prepare(`SELECT group_id, access, granted_by, granted_at FROM artefact_grants
          WHERE artefact_id = 'a001' ORDER BY group_id`)
        .all()
        .then(({ results }) => results)

    // Named-column insert, then the upsert on (artefact_id, group_id) changes the role and prunes.
    await db
      .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
        VALUES ('a001', 'synced', 'reader', 'admin', 7)
        ON CONFLICT (artefact_id, group_id) DO UPDATE SET access = excluded.access`)
      .run()
    await db.batch(
      write(
        [
          { group: 'synced', access: 'editor' },
          { group: 'team', access: 'manager' },
        ],
        8,
      ),
    )
    expect(await grants()).toEqual([
      { group_id: 'synced', access: 'editor', granted_by: 'member', granted_at: 8 },
      { group_id: 'team', access: 'manager', granted_by: 'member', granted_at: 8 },
    ])
    // Unchanged roles keep their grantor and time.
    await db.batch(write([{ group: 'team', access: 'manager' }], 9))
    expect(await grants()).toEqual([
      { group_id: 'team', access: 'manager', granted_by: 'member', granted_at: 8 },
    ])
    // Unknown and ineligible groups still roll back with the error the Worker maps.
    for (const groups of [
      [{ group: 'missing', access: 'reader' }],
      [{ group: 'partners', access: 'editor' }],
      [{ group: 'former', access: 'reader' }],
    ]) {
      const error = await db.batch(write(groups, 10)).catch((caught: unknown) => caught)
      expect(() => checkGrantWrite(error)).toThrow(GroupGrantWriteError)
    }
    await expect(
      db
        .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
          VALUES ('a001', NULL, 'reader', 'admin', 1)`)
        .run(),
    ).rejects.toThrow('NOT NULL constraint failed: artefact_grants.group_id')
    expect(await grants()).toEqual([
      { group_id: 'team', access: 'manager', granted_by: 'member', granted_at: 8 },
    ])
    await db.batch(write([], 11))
    expect(await grants()).toEqual([])

    // Local deletion semantics are unchanged.
    await db.prepare("DELETE FROM groups WHERE id = 'partners'").run()
    expect(
      await db.prepare("SELECT COUNT(*) AS n FROM artefact_grants WHERE group_id = 'partners'").first('n'),
    ).toBe(0)
    await db.prepare("DELETE FROM artefacts WHERE id = 'a002'").run()
    expect(
      await db.prepare("SELECT COUNT(*) AS n FROM artefact_grants WHERE artefact_id = 'a002'").first('n'),
    ).toBe(0)
    await integrity()
  }
})
