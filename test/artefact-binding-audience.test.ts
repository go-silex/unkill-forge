import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, page } from './groups-helpers'
import { documentPage, formValue, read, runtime, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db, BLOBS: bucket } = env as typeof env & Pick<Env, 'DB' | 'BLOBS'>
const binding = { source: 'directory', externalType: 'client', externalId: 'client-42' }
const external = { externalGroup: binding, access: 'reader' }
const manual = { group: 'staff-review', access: 'editor' }
const boundRow = {
  group: 'client-review',
  name: 'Client review',
  affiliation: 'external',
  kind: 'client',
  status: 'active',
  binding,
  access: 'reader',
}
const manualRow = {
  group: 'staff-review',
  name: 'Staff review',
  affiliation: 'internal',
  kind: null,
  status: 'active',
  binding: null,
  access: 'editor',
}
const files = [{ path: 'index.html', content: 'A review document' }]

async function fixture() {
  const context = await groupFixture()
  const { owner, send } = context
  const staff = await createGroup(owner, 'staff-review', 'Staff review', 'internal')
  const id = crypto.randomUUID()
  await db.batch([
    db
      .prepare(`INSERT INTO groups (id, slug, name, affiliation, kind, status, provider, created_by, created_at)
      VALUES (?, 'client-review', 'Client review', 'external', 'client', 'active', 'directory', NULL, 1)`)
      .bind(id),
    db
      .prepare(`INSERT INTO group_bindings (group_id, source_id, external_type, external_id, last_synced_at)
      VALUES (?, 'directory', 'client', 'client-42', 1)`)
      .bind(id),
  ])
  const token = await apiAccess(owner)
  return { ...context, id, staff, token, own: forgeTools(send, token) }
}

it('resolves mixed identifiers and exposes canonical grants only to managers', async () => {
  const context = await fixture()
  const { own, owner, send, id, staff } = context
  const slug = 'bound-review'
  const audience = { internalAccess: 'none', groups: [boundRow, manualRow] }
  expect(
    await own('publish', {
      slug,
      mode: 'replace',
      files,
      expectedRevision: 0,
      audience: { internalAccess: 'none', groups: [manual, external] },
    }),
  ).toEqual({ revision: 1, url: `${read}/a/${slug}/`, audience })
  expect(await own('get_artefact', { slug })).toMatchObject({ audience })
  expect(await own('set_audience', { slug, groups: [external, manual] })).toEqual(audience)
  const snapshot = formValue(await page(owner, documentPage(slug)), 'grantSnapshot')
  const bytes = snapshot.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? []
  expect(JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)))).toEqual([
    [id, 'client-review', 'reader'],
    [staff.groupId, 'staff-review', 'editor'],
  ])
  const audit = await db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.audience'")
    .all<{ detail_json: string }>()
  expect(audit.results.map((row) => JSON.parse(row.detail_json))).toEqual([
    { before: { internalAccess: 'editor', groups: [] }, after: audience },
  ])
  const reader = await addMember(context, 'staff-reader', 'internal')
  const readers = await createGroup(owner, 'staff-readers', 'Staff readers', 'internal')
  await groupChange(owner, readers, 'add-member', { memberId: reader.id })
  await own('set_audience', {
    slug,
    groups: [manual, external, { group: 'staff-readers', access: 'reader' }],
  })
  const viewer = forgeTools(send, await apiAccess(reader.browser))
  const metadata = await viewer('get_artefact', { slug })
  expect(metadata).toMatchObject({ access: 'reader' })
  expect(metadata).not.toHaveProperty('audience')
  const unchanged = await own('publish', { slug, mode: 'replace', files, expectedRevision: 1 })
  expect(unchanged).toMatchObject({ revision: 2 })
  expect(unchanged).not.toHaveProperty('audience')
})

it('rejects duplicate aliases, unknown bindings, extra keys and external write access atomically', async () => {
  const { own } = await fixture()
  const slug = 'binding-atomic'
  const input = { slug, mode: 'replace', files, expectedRevision: 0 }
  const good = { internalAccess: 'none', groups: [external, manual] }
  await own('publish', { ...input, audience: good })
  const invalid = [
    [external, { group: 'client-review', access: 'reader' }],
    [external, external],
    [manual, { externalGroup: { ...binding, externalId: 'missing' }, access: 'reader' }],
    [{ ...external, group: 'client-review' }],
    [{ ...external, extra: true }],
    [{ externalGroup: { ...binding, extra: true }, access: 'reader' }],
    [{ ...external, access: 'editor' }],
    [{ ...external, access: 'manager' }],
  ]
  for (const groups of invalid) {
    expect(await own('set_audience', { slug, internalAccess: 'manager', groups })).toMatchObject({
      error: 'invalid_input',
    })
    expect(
      await own('publish', {
        ...input,
        expectedRevision: 1,
        audience: { internalAccess: 'manager', groups },
      }),
    ).toMatchObject({ error: 'invalid_input' })
    expect(await own('get_artefact', { slug })).toMatchObject({
      revision: 1,
      audience: { internalAccess: 'none', groups: [boundRow, manualRow] },
    })
  }
})

it('preserves archived grants unchanged and rejects new or modified grants through either identifier', async () => {
  const { own, id } = await fixture()
  const slug = 'archive-review'
  const input = { slug, mode: 'replace', files, expectedRevision: 0 }
  await own('publish', { ...input, audience: { groups: [external] } })
  await own('publish', { ...input, slug: 'archive-other' })
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(id).run()
  const row = { ...boundRow, status: 'archived' }
  let revision = 1
  for (const grant of [external, { group: 'client-review', access: 'reader' }]) {
    expect(await own('set_audience', { slug, groups: [grant] })).toEqual({
      internalAccess: 'editor',
      groups: [row],
    })
    expect(
      await own('publish', { ...input, expectedRevision: revision, audience: { groups: [grant] } }),
    ).toMatchObject({ revision: revision + 1, audience: { groups: [row] } })
    revision++
    expect(await own('set_audience', { slug: 'archive-other', groups: [grant] })).toMatchObject({
      error: 'invalid_input',
    })
    expect(
      await own('publish', {
        ...input,
        slug: 'archive-other',
        expectedRevision: 1,
        audience: { groups: [grant] },
      }),
    ).toMatchObject({ error: 'invalid_input' })
    expect(await own('set_audience', { slug, groups: [{ ...grant, access: 'editor' }] })).toMatchObject({
      error: 'invalid_input',
    })
    expect(
      await own('publish', {
        ...input,
        expectedRevision: revision,
        audience: { groups: [{ ...grant, access: 'editor' }] },
      }),
    ).toMatchObject({ error: 'invalid_input' })
  }
})

it('rejects changed archived internal grants by slug and binding', async () => {
  const { own } = await fixture()
  const id = crypto.randomUUID()
  const key = { source: 'directory', externalType: 'unit', externalId: 'unit-1' }
  const byBinding = { externalGroup: key, access: 'reader' }
  await db.batch([
    db
      .prepare(`INSERT INTO groups (id, slug, name, affiliation, kind, status, provider, created_by, created_at)
      VALUES (?, 'bound-unit', 'Bound unit', 'internal', 'unit', 'active', 'directory', NULL, 1)`)
      .bind(id),
    db
      .prepare(`INSERT INTO group_bindings (group_id, source_id, external_type, external_id, last_synced_at)
      VALUES (?, 'directory', 'unit', 'unit-1', 1)`)
      .bind(id),
  ])
  const slug = 'bound-unit-document'
  const input = { slug, mode: 'replace', files, expectedRevision: 0 }
  expect(await own('publish', { ...input, audience: { groups: [byBinding] } })).toMatchObject({ revision: 1 })
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(id).run()
  for (const grant of [byBinding, { group: 'bound-unit', access: 'reader' }]) {
    const changed = [{ ...grant, access: 'editor' }]
    expect(await own('set_audience', { slug, groups: changed })).toMatchObject({ error: 'invalid_input' })
    expect(
      await own('publish', { ...input, expectedRevision: 1, audience: { groups: changed } }),
    ).toMatchObject({ error: 'invalid_input' })
  }
  expect(await own('get_artefact', { slug })).toMatchObject({
    revision: 1,
    audience: { groups: [{ group: 'bound-unit', access: 'reader', status: 'archived', binding: key }] },
  })
})

it('resolves the binding at commit after blob storage begins', async () => {
  const { own, id, token } = await fixture()
  const slug = 'binding-race'
  let interleaved = false
  const contender = forgeTools(
    runtime({
      BLOBS: {
        get: bucket.get.bind(bucket),
        async put(
          key: string,
          value: Uint8Array,
          options: R2PutOptions & { onlyIf: Headers | R2Conditional },
        ) {
          await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(id).run()
          interleaved = true
          return bucket.put(key, value, options)
        },
      } as R2Bucket,
    }),
    token,
  )
  expect(
    await contender('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: 'Unique race bytes' }],
      expectedRevision: 0,
      audience: { groups: [external] },
    }),
  ).toMatchObject({ error: 'invalid_input' })
  expect(interleaved).toBe(true)
  expect(await own('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
})
