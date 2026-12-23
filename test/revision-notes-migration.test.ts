import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, runtime } from './http'
import { mockProvider, setupOidc } from './oidc'
import { reset } from './storage'

setupOidc()
const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

it('keeps previous Worker named-column publishes compatible before and after the notes migration', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0020'),
  )
  const ownerId = crypto.randomUUID()
  await db
    .prepare(
      "INSERT INTO members (id, kind, name, role, status, created_at) VALUES (?, 'human', 'Legacy owner', 'publisher', 'active', 1)",
    )
    .bind(ownerId)
    .run()
  const artefact = db.prepare(`INSERT INTO artefacts
    (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
    VALUES (?1, ?1, 'Legacy document', 'private', 0, ?2, 1, 1, ?2)`)
  const revision = db.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
    VALUES (?, ?, ?, 1, 'Legacy publish')`)
  const file = db.prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
    VALUES (?, ?, 'index.html', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', 5, 'text/html')`)
  const head = db.prepare('UPDATE artefacts SET current_revision = ? WHERE id = ?')
  await db.batch([
    artefact.bind('before-upgrade', ownerId),
    revision.bind('before-upgrade', 1, ownerId),
    file.bind('before-upgrade', 1),
    head.bind(1, 'before-upgrade'),
  ])
  await applyD1Migrations(db, TEST_MIGRATIONS)
  await db.batch([
    artefact.bind('during-rollout', ownerId),
    revision.bind('during-rollout', 1, ownerId),
    file.bind('during-rollout', 1),
    head.bind(1, 'during-rollout'),
    revision.bind('before-upgrade', 2, ownerId),
    file.bind('before-upgrade', 2),
    head.bind(2, 'before-upgrade'),
  ])
  expect(
    (await db.prepare('SELECT count(*) AS count FROM revision_notes').first<{ count: number }>())?.count,
  ).toBe(0)
  const send = runtime()
  const administrator = await mockProvider().signedIn(send, admin)
  const call = forgeTools(send, await apiAccess(administrator))
  expect(await call('get_notes', { slug: 'before-upgrade' })).toEqual({ revision: 2, notes: null })
  expect(await call('get_notes', { slug: 'during-rollout' })).toEqual({ revision: 1, notes: null })
  expect(await call('get_artefact', { slug: 'before-upgrade' })).toMatchObject({
    revision: 2,
    hasNotes: false,
  })
  expect(await call('get_artefact', { slug: 'during-rollout' })).toMatchObject({
    revision: 1,
    hasNotes: false,
  })
  expect(await call('restore_revision', { slug: 'before-upgrade', revision: 1 })).toEqual({ revision: 3 })
  expect(await call('get_notes', { slug: 'before-upgrade' })).toEqual({ revision: 3, notes: null })
  expect(
    (await db.prepare('SELECT count(*) AS count FROM revision_notes').first<{ count: number }>())?.count,
  ).toBe(0)
})
