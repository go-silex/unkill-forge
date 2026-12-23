import { applyD1Migrations, type D1Migration, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, runtime } from './http'
import { mockProvider, setupOidc } from './oidc'
import { reset } from './storage'

setupOidc()
const { DB: db, TEST_MIGRATIONS } = env as typeof env & { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

it('keeps existing audiences and accepts the previous Worker’s named-column publish writes during rollout', async () => {
  await reset()
  await applyD1Migrations(
    db,
    TEST_MIGRATIONS.filter(({ name }) => name < '0019_artefact_grants.sql'),
  )
  const ownerId = crypto.randomUUID()
  await db.batch([
    db
      .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES (?, 'human', 'Legacy owner', 'publisher', 'active', 1)`)
      .bind(ownerId),
    db
      .prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
      VALUES (?, 'legacy-group', 'Legacy group', 'internal', ?, 1)`)
      .bind(crypto.randomUUID(), ownerId),
  ])
  const insert = db.prepare(`INSERT INTO artefacts
    (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
    VALUES (?1, ?1, 'Rollout example', 'private', 0, ?2, 1, 1, ?2)`)
  const revision = db.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
    VALUES (?, ?, ?, 1, 'Previous Worker publish')`)
  const file = db.prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
    VALUES (?, ?, 'index.html', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', 5, 'text/html')`)
  const head = db.prepare('UPDATE artefacts SET current_revision = ?, internal_access = ? WHERE id = ?')
  await db.batch([
    insert.bind('before-upgrade', ownerId),
    revision.bind('before-upgrade', 1, ownerId),
    file.bind('before-upgrade', 1),
    head.bind(1, 'reader', 'before-upgrade'),
  ])
  await applyD1Migrations(db, TEST_MIGRATIONS)

  await db.batch([
    insert.bind('during-rollout', ownerId),
    revision.bind('during-rollout', 1, ownerId),
    file.bind('during-rollout', 1),
    db.prepare("UPDATE artefacts SET current_revision = 1 WHERE id = 'during-rollout'"),
  ])
  const send = runtime()
  const administrator = await mockProvider().signedIn(send, admin)
  const own = forgeTools(send, await apiAccess(administrator))
  expect(await own('get_artefact', { slug: 'during-rollout' })).toMatchObject({
    revision: 1,
    audience: { internalAccess: 'editor', groups: [] },
    owner: { id: ownerId },
  })
  expect(await own('get_artefact', { slug: 'before-upgrade' })).toMatchObject({
    revision: 1,
    audience: { internalAccess: 'reader', groups: [] },
    owner: { id: ownerId },
  })
  const groups = [{ group: 'legacy-group', access: 'reader' }]
  const grants = [
    {
      ...groups[0],
      name: 'Legacy group',
      affiliation: 'internal',
      kind: null,
      status: 'active',
      binding: null,
    },
  ]
  expect(await own('set_audience', { slug: 'before-upgrade', groups })).toEqual({
    internalAccess: 'reader',
    groups: grants,
  })
  await db.batch([
    revision.bind('before-upgrade', 2, ownerId),
    file.bind('before-upgrade', 2),
    head.bind(2, 'editor', 'before-upgrade'),
  ])
  expect(await own('get_artefact', { slug: 'before-upgrade' })).toMatchObject({
    revision: 2,
    audience: { internalAccess: 'editor', groups: grants },
  })
})
