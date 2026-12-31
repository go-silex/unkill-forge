import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migration = '0034_artefact_archive.sql'

const oldInsert = (id: string) =>
  db
    .prepare(`INSERT INTO artefacts
      (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
      VALUES (?1, ?1, ?1, 'private', 0, 'publisher', 1, 1, 'publisher')`)
    .bind(id)
const rows = async () =>
  (await db.prepare('SELECT * FROM artefacts ORDER BY id').all<Record<string, unknown>>()).results

it('archives nothing and keeps the writes of the previous Worker', async () => {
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
    oldInsert('b'),
  ])
  const before = await rows()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name <= migration),
  )
  expect(await rows()).toEqual(before.map((row) => ({ ...row, archived_at: null })))

  await oldInsert('c').run()
  // The previous Worker publishes and deletes without naming the column: an archived document stays archived.
  await db.prepare("UPDATE artefacts SET archived_at = 5 WHERE id = 'a'").run()
  await db
    .prepare(`UPDATE artefacts SET current_revision = ?, title = COALESCE(?, title),
      internal_access = COALESCE(?, internal_access), updated_at = MAX(?, updated_at) WHERE id = ?`)
    .bind(1, null, null, 9, 'a')
    .run()
  expect((await rows()).map(({ id, archived_at }) => [id, archived_at])).toEqual([
    ['a', 5],
    ['b', null],
    ['c', null],
  ])
})
