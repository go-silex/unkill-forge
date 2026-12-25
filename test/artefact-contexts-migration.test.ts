import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migration = '0032_artefact_contexts.sql'
const before = TEST_MIGRATIONS.filter(({ name }) => name < migration)

// Synthetic standalone data of the previous schema, written as the previous Worker does.
const member = `INSERT INTO members (id, kind, name, role, status, created_at, generation, affiliation)
  VALUES ('member', 'human', 'Member', 'publisher', 'active', 1, 1, 'internal')`
const publish = (slug: string) => [
  db
    .prepare(`INSERT INTO artefacts
      (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
      VALUES (?1, ?1, ?1, 'private', 0, 'member', 1, 1, 'member')`)
    .bind(slug),
  db
    .prepare("INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES (?, 1, 'member', 1)")
    .bind(slug),
  db
    .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
      VALUES (?, 1, 'index.html', '${'a'.repeat(64)}', 5, 'text/html')`)
    .bind(slug),
  db
    .prepare(`INSERT INTO uploads (token_hash, upload_id, member_id, slug, path, sha256, size, content_type,
        state, expires_at, created_at, member_generation)
      VALUES (?1, ?1, 'member', ?1, 'index.html', '${'b'.repeat(64)}', 5, 'text/html', 'pending', 9, 1, 1)`)
    .bind(slug),
  db.prepare('UPDATE artefacts SET current_revision = 1, updated_at = 2 WHERE id = ?').bind(slug),
]
const added = ['context_instance', 'context_ref']
const rows = async () => {
  const tables = ['artefacts', 'revisions', 'files', 'uploads', 'members', 'audit_log']
  const results = await db.batch<Record<string, unknown>>(
    tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
  )
  const contexts = results.flatMap(({ results }) =>
    results.flatMap((row) => added.map((name) => row[name] ?? null)),
  )
  return {
    contexts: [...new Set(contexts)],
    data: results.map(({ results }) =>
      results.map((row) => Object.fromEntries(Object.entries(row).filter(([name]) => !added.includes(name)))),
    ),
  }
}
const objects = async () =>
  (
    await db
      .prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT IN ('artefacts', 'uploads',
        'd1_migrations', 'artefact_context_immutable') AND name NOT LIKE 'sqlite_%' ORDER BY name`)
      .all()
  ).results

it('adds contexts to a populated database without assigning any, and keeps the previous Worker’s writes', async () => {
  await reset()
  await applyD1Migrations(db, before)
  await db.batch([db.prepare(member), ...publish('earlier')])
  const [data, schema] = [await rows(), await objects()]

  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name <= migration),
  )
  expect(await rows()).toEqual({ ...data, contexts: [null] })
  expect(await objects()).toEqual(schema)
  await db.batch(publish('later'))
  expect((await rows()).contexts).toEqual([null])
  expect(
    await db.prepare("SELECT internal_access, owner_id FROM artefacts WHERE id = 'later'").first(),
  ).toEqual({ internal_access: 'editor', owner_id: 'member' })
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  expect(await db.prepare('PRAGMA quick_check').first('quick_check')).toBe('ok')
})

it('accepts on an empty database only a complete, well-formed context', async () => {
  await reset()
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.prepare(member).run()
  const insert = (slug: string, instance: string | null, ref: string | null) =>
    db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
        updated_at, context_instance, context_ref) VALUES (?1, ?1, ?1, 'private', 0, 'member', 1, 1, ?2, ?3)`)
      .bind(slug, instance, ref)
      .run()
  for (const [instance, ref] of [
    [null, 'ctx-a'],
    ['forge', null],
    ['', 'ctx-a'],
    ['forge', ''],
    ['forge', 'ctx a'],
    ['forge', 'ctx-é'],
    ['forge', 'x'.repeat(129)],
  ])
    await expect(insert('refused', instance, ref)).rejects.toThrow('CHECK constraint failed')
  for (const [index, ref] of ['!', '~', 'ctx-unit-a', 'x'.repeat(128)].entries())
    await insert(`kept-${index}`, 'forge', ref)
  expect(await db.prepare('SELECT count(*) AS n FROM artefacts').first('n')).toBe(4)
})
