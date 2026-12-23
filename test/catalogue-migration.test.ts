import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { reset } from './storage'

const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migration = '0023_catalogue_title.sql'

function oldInsert(id: string, slug: string, title: string) {
  return db
    .prepare(`INSERT INTO artefacts
    (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
    VALUES (?, ?, ?, 'private', 0, 'publisher', 1, 1, 'publisher')`)
    .bind(id, slug, title)
}

async function titles(order: 'old' | 'new') {
  const sql =
    order === 'old'
      ? `SELECT id, catalogue_title AS display_title, display_title_key FROM artefacts INDEXED BY artefacts_catalogue_display_title
      WHERE visibility = 'private' AND deleted_at IS NULL ORDER BY hex(lower(catalogue_title)) || '!' || id`
      : `SELECT id, catalogue_title AS display_title, display_title_key FROM artefacts INDEXED BY artefacts_catalogue_title_seek
      WHERE visibility = 'private' AND deleted_at IS NULL ORDER BY display_title_key, id`
  return (await db.prepare(sql).all()).results
}

async function oldUpdate(sql: string, ...args: string[]) {
  const [update, changes] = await db.batch([
    db.prepare(sql).bind(...args),
    db.prepare('SELECT changes() AS count'),
  ])
  expect(update.meta.changes).toBe(1)
  expect(changes.results).toEqual([{ count: 1 }])
}

it('backfills and maintains catalogue titles for the previous worker during rollout', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < migration),
  )
  await db.batch([
    db.prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES ('publisher', 'human', 'Publisher', 'publisher', 'active', 1)",
    ),
    oldInsert('a', 'zebra', '  Zebra  '),
    oldInsert('b', 'alpha', '\u00a0\ufeff'),
    oldInsert('c', 'ecole', 'École'),
    oldInsert('d', 'apple-one', 'apple'),
    oldInsert('e', 'apple-two', 'Apple'),
  ])
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name <= migration),
  )

  const backfilled = [
    { id: 'b', display_title: 'alpha', display_title_key: 'alpha' },
    { id: 'd', display_title: 'apple', display_title_key: 'apple' },
    { id: 'e', display_title: 'Apple', display_title_key: 'apple' },
    { id: 'a', display_title: 'Zebra', display_title_key: 'zebra' },
    { id: 'c', display_title: 'École', display_title_key: 'École' },
  ]
  expect(await titles('new')).toEqual(backfilled)
  expect(await titles('old')).toEqual(backfilled)

  const [insert, insertChanges] = await db.batch([
    oldInsert('f', 'bravo', '  '),
    db.prepare('SELECT changes() AS count'),
  ])
  expect(insert.meta.changes).toBe(1)
  expect(insertChanges.results).toEqual([{ count: 1 }])
  expect(
    await db
      .prepare("SELECT catalogue_title AS display_title, display_title_key FROM artefacts WHERE id = 'f'")
      .first(),
  ).toEqual({ display_title: 'bravo', display_title_key: 'bravo' })

  await oldUpdate(
    'UPDATE artefacts SET slug = ?, updated_at = MAX(?, updated_at) WHERE id = ? AND slug = ? AND deleted_at IS NULL',
    'charlie',
    '2',
    'f',
    'bravo',
  )
  expect(
    await db
      .prepare("SELECT catalogue_title AS display_title, display_title_key FROM artefacts WHERE id = 'f'")
      .first(),
  ).toEqual({ display_title: 'charlie', display_title_key: 'charlie' })
  await oldUpdate(
    'UPDATE artefacts SET current_revision = 1, title = COALESCE(?, title), updated_at = MAX(?, updated_at) WHERE id = ?',
    '  Banana  ',
    '3',
    'f',
  )
  expect(
    await db
      .prepare("SELECT catalogue_title AS display_title, display_title_key FROM artefacts WHERE id = 'f'")
      .first(),
  ).toEqual({ display_title: 'Banana', display_title_key: 'banana' })
  await oldUpdate('UPDATE artefacts SET slug = ? WHERE id = ?', 'delta', 'f')
  await oldUpdate('UPDATE artefacts SET title = COALESCE(?, title) WHERE id = ?', ' ', 'f')
  expect(
    await db
      .prepare("SELECT catalogue_title AS display_title, display_title_key FROM artefacts WHERE id = 'f'")
      .first(),
  ).toEqual({ display_title: 'delta', display_title_key: 'delta' })

  expect(await titles('new')).toEqual(await titles('old'))
  expect(
    (
      await db
        .prepare(`SELECT id FROM artefacts INDEXED BY artefacts_catalogue_title_seek
    WHERE visibility = 'private' AND deleted_at IS NULL AND (display_title_key, id) > (?, ?)
    ORDER BY display_title_key, id`)
        .bind('apple', 'd')
        .all()
    ).results,
  ).toEqual([{ id: 'e' }, { id: 'f' }, { id: 'a' }, { id: 'c' }])
})
