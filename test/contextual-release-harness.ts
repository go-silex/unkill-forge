import type { Runtime } from '../src/config'
import { db } from './actor-projection-helpers'

// Watches what an operation reads after its author lost the Manager rank.
export const owned = (subject: string) =>
  db
    .prepare('UPDATE artefacts SET owner_id = (SELECT id FROM members WHERE delegated_subject = ?)')
    .bind(subject)
    .run()

// The target with every access to the database observed: `change` runs right before the one at `at`, and
// `after` receives the SQL of that access and of those that follow.
export function observed(target: Runtime, change: () => Promise<unknown>) {
  const step = { at: 0, seen: 0, after: [] as string[] }
  const inner = new WeakMap<object, { statement: D1PreparedStatement; sql: string }>()
  const reach = async (sql: string) => {
    step.seen += 1
    if (step.seen === step.at) await change()
    if (step.at && step.seen >= step.at) step.after.push(sql)
  }
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(_, property) {
        const value = Reflect.get(statement, property)
        if (property === 'bind') return (...values: unknown[]) => wrap(statement.bind(...values), sql)
        return async (...args: unknown[]) => {
          await reach(sql)
          return value.apply(statement, args)
        }
      },
    })
    inner.set(proxy, { statement, sql })
    return proxy
  }
  const DB = new Proxy(target.env.DB, {
    get(database, property) {
      if (property === 'prepare') return (sql: string) => wrap(database.prepare(sql), sql)
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const known = statements.map((statement) => inner.get(statement))
          await reach(known.map((entry) => entry?.sql).join(';'))
          return database.batch(statements.map((statement, index) => known[index]?.statement ?? statement))
        }
      const value = Reflect.get(database, property)
      return typeof value === 'function' ? value.bind(database) : value
    },
  })
  return { step, target: { ...target, env: { ...target.env, DB } } }
}

// Runs `request` once for each access it makes to the database, its author losing the Manager rank right
// before that access, and returns every answer given although the document was still read afterwards.
export async function withdrawnAtEachRead<T>(target: Runtime, request: (target: Runtime) => Promise<T>) {
  const answers: T[] = []
  for (let at = 1; ; at++) {
    await owned('user-1')
    const { step, target: watched } = observed(target, () => owned('user-9'))
    step.at = at
    const answer = await request(watched)
    if (step.seen < at) return answers
    if (step.after.some((sql) => /\b(artefacts|artefact_grants|share_links)\b/.test(sql)))
      answers.push(answer)
  }
}
