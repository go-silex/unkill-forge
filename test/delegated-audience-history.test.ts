import { expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { type GroupDescriber, setDelegatedAudience } from '../src/core/delegated-audience'
import { artefact, db, delegated, grantReference, localMember, seedFounder } from './actor-projection-helpers'
import { runtime } from './delegated-operation-harness'
import { setupStorage } from './http'
import { presentedAudience } from './presented-audience'

// What an audience read and a guarded edit cost as the history of the document grows (#329), on synthetic
// D1 rows. The assertions hold on any machine; the measures are test annotations, times included:
//   node node_modules/vitest/vitest.mjs run test/delegated-audience-history.test.ts --reporter=verbose
setupStorage()

// Entries of each kind in the audit log. `grants` are the changes the version counts; `ignored` are audience
// changes of the same document by a local member; `published` are its publications; `elsewhere` are grant
// changes of another document.
type Workload = { grants: number; ignored: number; published: number; elsewhere: number }
const series = 20
const label = 'Synthetic label'

type Statement = { sql: string; args: unknown[] }
// `rows` are the rows read by each statement of the trip.
type Trip = { statements: Statement[]; rows: number[]; sqlMs: number }

// The admitted runtime on a database that records each round trip. `first()` returns no metrics, so it runs
// the same statement through `all()`.
function recording() {
  const trips: Trip[] = []
  const known = new WeakMap<D1PreparedStatement, Statement>()
  const record = (statements: Statement[], results: D1Result[]) => {
    trips.push({
      statements,
      rows: results.map(({ meta }) => meta.rows_read),
      sqlMs: results.reduce((sum, { meta }) => sum + meta.duration, 0),
    })
  }
  const prepare = (sql: string) => ({
    bind(...args: unknown[]) {
      const statement = db.prepare(sql).bind(...args)
      known.set(statement, { sql, args })
      return Object.assign(statement, {
        async first() {
          const result = await statement.all()
          record([{ sql, args }], [result])
          return result.results[0] ?? null
        },
      })
    },
  })
  const batch = async (statements: D1PreparedStatement[]) => {
    const results = await db.batch(statements)
    record(
      statements.flatMap((statement) => known.get(statement) ?? []),
      results,
    )
    return results
  }
  const DB = { prepare, batch } as unknown as D1Database
  const target: Runtime = { ...runtime, env: { ...runtime.env, DB } }
  return { trips, target }
}

// The application's group description, an in-process double whose time is kept apart.
function application() {
  const lookup = { calls: 0, ms: 0 }
  const describer: GroupDescriber = {
    async describe(refs) {
      const start = performance.now()
      lookup.calls += 1
      const groups = refs.map((ref) => ({
        ref,
        discoverable: true as const,
        active: true,
        label,
        kind: 'team',
        affiliation: 'internal' as const,
        eligible: true,
      }))
      lookup.ms += performance.now() - start
      return { outcome: 'described', groups }
    },
  }
  return { lookup, describer }
}

type Observation = {
  trips: Trip[]
  lookup: { calls: number; ms: number }
  wallMs: number
}
async function observe<T>(
  operation: (target: Runtime, describer: GroupDescriber) => Promise<T>,
): Promise<Observation & { result: T }> {
  const { trips, target } = recording()
  const { lookup, describer } = application()
  const start = performance.now()
  const result = await operation(target, describer)
  const wallMs = performance.now() - start - lookup.ms
  return { result, trips, lookup, wallMs }
}

const read = (actor: DelegatedProjection) =>
  observe((target, describer) => presentedAudience(target, actor, describer, 'doc'))

// One real grant change, confirmed on a fresh presentation that is not part of the measure.
async function edit(actor: DelegatedProjection) {
  const { presentation, groups } = (await read(actor)).result
  const access = groups[0].access === 'reader' ? 'editor' : 'reader'
  return observe((target, describer) =>
    setDelegatedAudience(target, actor, describer, 'doc', {
      groups: [{ reference: 'grp-a', access }],
      presentation,
    }),
  )
}

// Copies of an entry that a real edit recorded, so that they keep the shape the version reads.
async function copyEntry(
  source: string,
  count: number,
  memberId: string,
  artefactId: string,
  action = 'artefact.audience',
) {
  if (count === 0) return
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      SELECT lower(hex(randomblob(16))), at - i, ?3, ?5, ?4, detail_json
      FROM audit_log JOIN n WHERE id = ?1`)
    .bind(source, count, memberId, artefactId, action)
    .run()
}

async function documentWith({ grants, ignored, published, elsewhere }: Workload) {
  await seedFounder()
  await localMember('local')
  const actor = await delegated('user-admin', { administration: { global: true, scopes: [] } })
  const id = await artefact({ slug: 'doc' })
  const other = await artefact({ slug: 'other' })
  await grantReference(id, 'grp-a', 'reader')
  await edit(actor)
  const entry = await db
    .prepare("SELECT id FROM audit_log WHERE action = 'artefact.audience' AND artefact_id = ?")
    .bind(id)
    .first<string>('id')
  if (!entry) throw new Error('Expected the recorded edit')
  await copyEntry(entry, grants - 1, actor.id, id)
  await copyEntry(entry, ignored, 'local', id)
  await copyEntry(entry, published, actor.id, id, 'artefact.publish')
  await copyEntry(entry, elsewhere, actor.id, other)
  return actor
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
// The clock of the local runtime counts whole milliseconds: only a mean over the series tells more.
const mean = (values: number[]) => Number((sum(values) / values.length).toFixed(2))

async function measure(workload: Workload) {
  const actor = await documentWith(workload)
  const reads: Observation[] = []
  const edits: Observation[] = []
  for (let run = 0; run < series; run += 1) {
    reads.push(await read(actor))
    // Each edit adds one entry to the history: only the first one meets exactly the workload.
    edits.push(await edit(actor))
  }
  const summary = (runs: Observation[]) => ({
    rows: sum(runs[0].trips.flatMap(({ rows }) => rows)),
    rowsPerStatement: runs[0].trips.map(({ rows }) => rows),
    lookups: runs[0].lookup.calls,
    lookupMs: mean(runs.map(({ lookup }) => lookup.ms)),
    sqlMs: mean(runs.map(({ trips }) => sum(trips.map(({ sqlMs }) => sqlMs)))),
    wallMs: mean(runs.map(({ wallMs }) => wallMs)),
  })
  return {
    read: summary(reads),
    edit: summary(edits),
    statements: edits[0].trips.flatMap((t) => t.statements),
  }
}

const versioned = ({ sql }: Statement) => sql.includes('FROM audit_log change')
const plan = async ({ sql, args }: Statement) => {
  const { results } = await db
    .prepare('EXPLAIN QUERY PLAN '.concat(sql))
    .bind(...args)
    .all<{ detail: string }>()
  return results.map(({ detail }) => detail)
}

const short: Workload = { grants: 2, ignored: 0, published: 0, elsewhere: 0 }
const workloads: [string, Workload][] = [
  ['a short history', short],
  ['a short history beside a long one of another document', { ...short, elsewhere: 1000 }],
  ['a short history among other audience changes of the document', { ...short, ignored: 1000 }],
  ['a short history among publications of the document', { ...short, published: 1000 }],
  ['a longer history', { ...short, grants: 200 }],
  ['a long history', { ...short, grants: 1000 }],
]
it.for(workloads)('reads and edits an audience with %s', async ([, workload], { annotate }) => {
  const measured = await measure(workload)
  const { grants, ignored, published } = workload
  // A read is a change refused for want of a presentation: the audience, the check of what it may open, then
  // the audience again to release it. An edit is the audience, that check and one batch. Each asks the
  // application for one description.
  const one = [expect.any(Number)]
  expect(measured.read.rowsPerStatement).toEqual([one, one, one])
  expect(measured.edit.rowsPerStatement).toEqual([one, one, Array(6).fill(expect.any(Number))])
  expect([measured.read.lookups, measured.edit.lookups]).toEqual([1, 1])
  // The version is evaluated by the read, the guard and the result, each through the index entries of the
  // document alone.
  const evaluations = measured.statements.filter(versioned)
  expect(evaluations).toHaveLength(3)
  const [readPlan, guardPlan, resultPlan] = await Promise.all(evaluations.map(plan))
  const plans = { read: readPlan, guard: guardPlan, result: resultPlan }
  for (const steps of Object.values(plans))
    expect(steps.filter((step) => /^\w+ (change|author)\b/.test(step))).toEqual([
      'SEARCH change USING INDEX audit_artefact_at (artefact_id=?)',
      expect.stringMatching(/^SEARCH author USING /),
    ])
  const ceiling = 100 + 2 * (grants + ignored + published)
  expect(measured.read.rows).toBeLessThan(2 * ceiling)
  expect(measured.edit.rows).toBeLessThan(3 * ceiling)
  await annotate(JSON.stringify({ workload, read: measured.read, edit: measured.edit, plans }))
})
