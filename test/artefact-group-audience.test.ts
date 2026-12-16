import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { admin, expectEntryBody, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db, BLOBS: bucket } = env as typeof env & Pick<Env, 'DB' | 'BLOBS'>

it('bounds opt-in grants and rejects malformed, repeated, unknown or overpowered groups without changing the audience', async () => {
  const { send, owner } = await groupFixture()
  await createGroup(owner, 'batch-01', 'First external group')
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 2 UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
      INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
      SELECT printf('group-%02d', n), printf('batch-%02d', n), printf('Group %02d', n),
      affiliation, created_by, created_at FROM groups, numbers WHERE slug = 'batch-01'`)
    .run()
  const own = forgeTools(send, await apiAccess(owner))
  const slug = 'group-limit'
  const input = { slug, mode: 'replace', files: [{ path: 'index.html', content: 'Group limit' }] }
  expect(await own('publish', { ...input, expectedRevision: 0 })).toMatchObject({ revision: 1 })
  expect(await own('get_artefact', { slug })).toMatchObject({
    audience: { internalAccess: 'editor', groups: [] },
  })
  const valid = Array.from({ length: 51 }, (_, n) => ({
    group: `batch-${String(n + 1).padStart(2, '0')}`,
    access: 'reader',
  }))
  const fifty = valid.slice(0, 50)
  const canonical = fifty.map((grant, index) => ({
    ...grant,
    name: index === 0 ? 'First external group' : `Group ${String(index + 1).padStart(2, '0')}`,
    affiliation: 'external',
    kind: null,
    status: 'active',
    binding: null,
  }))
  expect(await own('set_audience', { slug, groups: [...fifty].reverse() })).toEqual({
    internalAccess: 'editor',
    groups: canonical,
  })
  expect(await own('set_audience', { slug, groups: fifty })).toEqual({
    internalAccess: 'editor',
    groups: canonical,
  })
  for (const groups of [
    valid,
    [{ group: 'bad slug', access: 'reader' }],
    [valid[0], valid[0]],
    [valid[50], { group: 'unknown-group', access: 'reader' }],
    [{ ...valid[0], access: 'editor' }],
    [{ ...valid[0], access: 'manager' }],
  ]) {
    expect(await own('set_audience', { slug, internalAccess: 'none', groups })).toMatchObject({
      error: 'invalid_input',
    })
  }
  expect(await own('publish', { ...input, expectedRevision: 1, audience: { groups: valid } })).toMatchObject({
    error: 'invalid_input',
  })
  expect(await own('get_artefact', { slug })).toMatchObject({
    revision: 1,
    audience: { internalAccess: 'editor', groups: canonical },
  })
  expect(await own('publish', { ...input, expectedRevision: 1, audience: { groups: fifty } })).toMatchObject({
    revision: 2,
  })
  expect(await own('set_audience', { slug, internalAccess: 'reader' })).toEqual({
    internalAccess: 'reader',
    groups: canonical,
  })
  expect(await own('set_audience', { slug, groups: [] })).toEqual({ internalAccess: 'reader', groups: [] })
  const { results } = await db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.audience'")
    .all<{ detail_json: string }>()
  expect(results.map(({ detail_json }) => JSON.parse(detail_json))).toEqual(
    expect.arrayContaining([
      {
        before: { internalAccess: 'editor', groups: [] },
        after: { internalAccess: 'editor', groups: canonical },
      },
      {
        before: { internalAccess: 'editor', groups: canonical },
        after: { internalAccess: 'reader', groups: canonical },
      },
      {
        before: { internalAccess: 'reader', groups: canonical },
        after: { internalAccess: 'reader', groups: [] },
      },
    ]),
  )
  expect(results).toHaveLength(3)
})

it('preserves historical archived grants but refuses new or changed access in every audience write', async () => {
  const fixture = await groupFixture()
  const { send, owner } = fixture
  const reader = await addMember(fixture, 'reviewer', 'internal')
  const group = await createGroup(owner, 'review-team', 'Review team', 'internal')
  await groupChange(owner, group, 'add-member', { memberId: reader.id })
  const own = forgeTools(send, await apiAccess(owner))
  const slug = 'document-under-review'
  const newSlug = 'other-review-document'
  const groups = [{ group: 'review-team', access: 'reader' }]
  const audience = { internalAccess: 'none', groups }
  const archivedAudience = {
    internalAccess: 'none',
    groups: [
      {
        ...groups[0],
        name: 'Review team',
        affiliation: 'internal',
        kind: null,
        status: 'archived',
        binding: null,
      },
    ],
  }
  const input = {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: 'Review document' }],
    expectedRevision: 0,
  }
  expect(await own('publish', { ...input, audience })).toMatchObject({ revision: 1 })
  expect(await own('publish', { ...input, slug: newSlug })).toMatchObject({ revision: 1 })
  const viewer = forgeTools(send, await apiAccess(reader.browser))
  expect(await viewer('read_file', { slug, path: 'index.html' })).toMatchObject({ text: 'Review document' })
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(group.groupId).run()
  expect(await viewer('read_file', { slug, path: 'index.html' })).toMatchObject({ error: 'not_found' })

  expect(await own('set_audience', { slug, groups })).toEqual(archivedAudience)
  expect(
    await own('set_audience', { slug, groups: [{ group: 'review-team', access: 'editor' }] }),
  ).toMatchObject({ error: 'invalid_input' })
  expect(await own('set_audience', { slug: newSlug, groups })).toMatchObject({ error: 'invalid_input' })
  expect(await own('publish', { ...input, slug: newSlug, expectedRevision: 1, audience })).toMatchObject({
    error: 'invalid_input',
  })
  expect(await own('get_artefact', { slug: newSlug })).toMatchObject({
    revision: 1,
    audience: { internalAccess: 'editor', groups: [] },
  })
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 1, audience: archivedAudience })
  expect(await own('set_audience', { slug, groups: [] })).toEqual({ internalAccess: 'none', groups: [] })
})

it('keeps the previous audience until a revision commits and audits only successful changes', async () => {
  const { send, owner } = await groupFixture()
  await createGroup(owner, 'first-review', 'First review')
  await createGroup(owner, 'next-review', 'Next review')
  const own = forgeTools(send, await apiAccess(owner))
  const slug = 'commit-audience'
  const base = { slug, mode: 'replace' }
  const first = { internalAccess: 'none', groups: [{ group: 'first-review', access: 'reader' }] }
  const next = { internalAccess: 'reader', groups: [{ group: 'next-review', access: 'reader' }] }
  const canonical = (audience: typeof first) => ({
    ...audience,
    groups: audience.groups.map((grant) => ({
      ...grant,
      name: grant.group === 'first-review' ? 'First review' : 'Next review',
      affiliation: 'external',
      kind: null,
      status: 'active',
      binding: null,
    })),
  })
  const initial = { ...base, files: [{ path: 'index.html', content: 'First body' }], expectedRevision: 0 }
  expect(
    await own('publish', {
      ...initial,
      audience: { internalAccess: 'none', groups: [{ group: 'missing-group', access: 'reader' }] },
    }),
  ).toMatchObject({ error: 'invalid_input' })
  expect(await own('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
  expect(await own('publish', { ...initial, audience: first })).toMatchObject({ revision: 1 })
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 1, audience: first })
  const share = await own('create_share_link', { slug })

  const winner = { ...base, files: [{ path: 'index.html', content: 'Winning body' }], expectedRevision: 1 }
  const losing = { ...base, files: [{ path: 'index.html', content: 'Losing body' }], expectedRevision: 1 }
  let interleaved = false
  const racing = runtime({
    BLOBS: {
      get: bucket.get.bind(bucket),
      async put(key: string, value: Uint8Array, options: R2PutOptions & { onlyIf: Headers | R2Conditional }) {
        expect(await own('get_artefact', { slug })).toMatchObject({ revision: 1, audience: first })
        expectEntryBody(await (await send(share.url)).text(), 'First body')
        expect(await own('publish', { ...winner, audience: next })).toMatchObject({ revision: 2 })
        interleaved = true
        return bucket.put(key, value, options)
      },
    } as R2Bucket,
  })
  const contender = forgeTools(racing, await apiAccess(owner))
  expect(
    await contender('publish', { ...losing, audience: { internalAccess: 'manager', groups: [] } }),
  ).toMatchObject({ error: 'conflict', currentRevision: 2 })
  expect(interleaved).toBe(true)
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 2, audience: next })
  expectEntryBody(await (await send(share.url)).text(), 'Winning body')
  expect(await own('list_revisions', { slug })).toMatchObject({ revisions: [{ number: 2 }, { number: 1 }] })

  const path = 'index.html'
  const uploads = await own('create_uploads', {
    slug,
    files: [{ path, size: 5, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' }],
  })
  expect(uploads).toMatchObject({ files: [{ path, uploadId: expect.any(String), url: expect.any(String) }] })
  const [{ uploadId, url }] = uploads.files
  expect((await send(url, { method: 'PUT', body: 'hello', headers: { 'Content-Length': '5' } })).status).toBe(
    204,
  )
  const withUpload = { ...base, files: [{ path, uploadId }], expectedRevision: 2 }
  expect(
    await own('publish', {
      ...withUpload,
      audience: {
        internalAccess: 'manager',
        groups: [...first.groups, { group: 'missing-group', access: 'reader' }],
      },
    }),
  ).toMatchObject({ error: 'invalid_input' })
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 2, audience: next })
  expectEntryBody(await (await send(share.url)).text(), 'Winning body')
  expect(await own('publish', { ...withUpload, audience: { internalAccess: 'none' } })).toMatchObject({
    revision: 3,
  })
  expectEntryBody(await (await send(share.url)).text(), 'hello')
  const preserved = { internalAccess: 'none', groups: next.groups }
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 3, audience: preserved })
  expect(
    await own('publish', {
      ...initial,
      files: [{ path, content: 'Fourth body' }],
      expectedRevision: 3,
      audience: { groups: [] },
    }),
  ).toMatchObject({ revision: 4 })
  const cleared = { internalAccess: 'none', groups: [] }
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 4, audience: cleared })
  expect((await send(share.url)).status).toBe(200)
  const { results } = await db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.audience'")
    .all<{ detail_json: string }>()
  expect(results.map(({ detail_json }) => JSON.parse(detail_json))).toEqual(
    expect.arrayContaining([
      { before: { internalAccess: 'editor', groups: [] }, after: canonical(first) },
      { before: canonical(first), after: canonical(next) },
      { before: canonical(next), after: canonical(preserved) },
      { before: canonical(preserved), after: cleared },
    ]),
  )
  expect(results).toHaveLength(4)
})

it('rolls back an uncommitted create when a competing publish wins the slug', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await createGroup(owner, 'winner-group', 'Winner group')
  const token = await apiAccess(owner)
  const own = forgeTools(send, token)
  const slug = 'create-race-audience'
  const base = { slug, mode: 'replace', expectedRevision: 0 }
  const audience = { internalAccess: 'none', groups: [{ group: 'winner-group', access: 'reader' }] }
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
          expect(await own('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
          expect(
            await own('publish', { ...base, files: [{ path: 'index.html', content: 'Winner' }], audience }),
          ).toMatchObject({ revision: 1, url: `${read}/a/${slug}/` })
          interleaved = true
          return bucket.put(key, value, options)
        },
      } as R2Bucket,
    }),
    token,
  )
  expect(
    await contender('publish', {
      ...base,
      files: [{ path: 'index.html', content: 'Loser' }],
      audience: { internalAccess: 'editor', groups: [] },
    }),
  ).toMatchObject({ error: 'conflict', currentRevision: 1 })
  expect(interleaved).toBe(true)
  expect(await own('get_artefact', { slug })).toMatchObject({ revision: 1, audience })
  expect(await own('read_file', { slug, path: 'index.html' })).toMatchObject({ revision: 1, text: 'Winner' })
})
