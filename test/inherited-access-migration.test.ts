import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migration = TEST_MIGRATIONS.find(({ name }) => name.endsWith('_inherited_access.sql'))?.name ?? ''

const oldInsert = (id: string) =>
  db
    .prepare(`INSERT INTO artefacts
      (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id,
        internal_access, context_instance, context_ref)
      VALUES (?1, ?1, ?1, 'private', 0, 'publisher', 1, 1, 'publisher', 'none', 'forge-example', 'ctx-unit-a')`)
    .bind(id)
const rows = async () =>
  (await db.prepare('SELECT * FROM artefacts ORDER BY id').all<Record<string, unknown>>()).results

it('keeps every document inheriting, those the previous Worker creates included', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < migration),
  )
  await db.batch([
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES ('publisher', 'human', 'Publisher', 'publisher', 'active', 1)",
    ),
    oldInsert('a'),
  ])
  const before = await rows()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name <= migration),
  )
  expect(await rows()).toEqual(before.map((row) => ({ ...row, inherits_access: 1 })))
  await oldInsert('b').run()
  expect((await rows()).map(({ id, inherits_access }) => [id, inherits_access])).toEqual([
    ['a', 1],
    ['b', 1],
  ])
})
