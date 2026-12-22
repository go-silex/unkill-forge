import { afterEach, describe, expect, it } from 'vitest'
import { artefact, db } from './actor-projection-helpers'
import {
  application,
  confirm,
  mcp,
  runtime,
  setupDelegatedOperations,
  token,
  toolResult,
} from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const slug = 'doc'
const { DB, BLOBS } = runtime.env
const puts: string[] = []
afterEach(() => {
  Object.assign(runtime.env, { DB, BLOBS })
  puts.length = 0
})

// Publication stores inline bytes in R2 before its database batch (docs/architecture.md). Records each
// store, and runs `change` between the access check and the first one.
function staging(change?: () => Promise<unknown>) {
  const epoch = 'SELECT epoch FROM blob_purge_epoch WHERE singleton = 1'
  const snapshots = new WeakSet<object>()
  let pending = change
  runtime.env.DB = new Proxy(DB, {
    get(inner, property) {
      if (property === 'prepare')
        return (sql: string) => {
          const statement = inner.prepare(sql)
          if (sql === epoch) snapshots.add(statement)
          return statement
        }
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (pending && statements.some((statement) => snapshots.has(statement))) {
            const run = pending
            pending = undefined
            await run()
          }
          return inner.batch(statements)
        }
      const value = Reflect.get(inner, property)
      return typeof value === 'function' ? value.bind(inner) : value
    },
  })
  runtime.env.BLOBS = new Proxy(BLOBS, {
    get(inner, property) {
      const value = Reflect.get(inner, property)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (property === 'put') puts.push(String(args[0]))
        return value.apply(inner, args)
      }
    },
  })
  return () => pending === undefined
}

const rename = (from: string, to: string) =>
  db.prepare('UPDATE artefacts SET slug = ?2 WHERE slug = ?1').bind(from, to)
const free = [rename(slug, 'away')]
const replace = [...free, rename('other', slug)]

// Everything a publication may leave in the database, besides the lookup entry.
async function state() {
  const rows = await db.batch([
    db.prepare('SELECT id, current_revision, title FROM artefacts ORDER BY id'),
    db.prepare('SELECT * FROM revisions ORDER BY artefact_id, number'),
    db.prepare('SELECT * FROM files ORDER BY artefact_id, revision, path'),
    db.prepare('SELECT id FROM members ORDER BY id'),
    db.prepare("SELECT id FROM audit_log WHERE action != 'authority.lookup' ORDER BY id"),
  ])
  return rows.map(({ results }) => results)
}

const writes: [string, (content: string) => [string, object]][] = [
  ['publish', (content) => ['publish', { slug, mode: 'replace', files: [{ path: 'index.html', content }] }]],
  [
    'edit_file',
    (newText) => ['edit_file', { slug, path: 'index.html', oldText: 'hello', newText, expectedRevision: 1 }],
  ],
]

// Two documents the caller manages, each with one published revision.
async function published() {
  const bearer = await token('user-editor')
  for (const name of [slug, 'other']) {
    const files = [{ path: 'index.html', content: 'hello' }]
    const sent = { slug: name, mode: 'replace', files, expectedRevision: 0 }
    expect((await toolResult(await mcp(bearer, 'publish', sent))).isError).toBe(false)
  }
  return bearer
}

describe.each(writes)('%s', (_name, call) => {
  it.each([
    ['freed', free],
    ['taken by another document', replace],
  ])('publishes no staged byte when its slug is %s after the access check', async (_change, change) => {
    const bearer = await published()
    const content = `staged ${crypto.randomUUID()}`
    const before = await state()
    const raced = staging(() => db.batch(change))
    const answer = await toolResult(await mcp(bearer, ...call(content)))
    expect([answer.isError, raced(), puts.length]).toEqual([true, true, 1])
    expect(['conflict', 'not_found']).toContain(answer.value.error)
    expect(await state()).toEqual(before)

    // The stored hash opens nothing: Forge asks for the bytes again, as for a hash it never saw.
    const sha256 = puts[0].slice('blobs/'.length)
    const files = [{ path: 'index.html', size: content.length, sha256 }]
    const { value } = await toolResult(await mcp(bearer, 'create_uploads', { slug: 'fresh', files }))
    expect(value.files[0]).toEqual({
      path: 'index.html',
      uploadId: expect.any(String),
      url: expect.any(String),
    })
  })

  it('stages nothing when another document took its slug before the access check', async () => {
    const bearer = await published()
    const before = await state()
    staging()
    application.during = async () => {
      application.during = undefined
      await db.batch(replace)
    }
    expect((await toolResult(await mcp(bearer, ...call('wrong target')))).isError).toBe(true)
    expect([puts, await state()]).toEqual([[], before])
  })

  it('stages nothing once access is refused', async () => {
    const bearer = await token('user-reader')
    await artefact({ slug, internal: 'reader' })
    await artefact({ slug: 'other', internal: 'none' })
    staging()
    for (const change of [[], replace]) {
      application.during = async () => {
        application.during = undefined
        if (change.length) await db.batch(change)
      }
      application.answer = confirm()
      expect((await toolResult(await mcp(bearer, ...call('refused')))).isError).toBe(true)
    }
    expect(puts).toEqual([])
  })
})
