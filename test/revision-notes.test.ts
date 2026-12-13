import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { purgeArtefact } from '../src/core/purge'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import {
  admin,
  configuredEnv,
  expectEntryBody,
  type Handle,
  listedId,
  read,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }
const files = [
  { path: 'index.html', content: '<h1>Original</h1>' },
  { path: 'asset.txt', content: 'asset' },
]
const notes = { global: 'Private speaker text', slides: [{ key: 'intro', body: 'Private slide text' }] }

async function ownerTools(send: Handle) {
  const owner = await mockProvider().signedIn(send, admin)
  return forgeTools(send, await apiAccess(owner))
}

it('versions notes with files, preserves metadata on notes-only edits, and restores the selected snapshot', async () => {
  const call = await ownerTools(runtime())
  const slug = 'notes-lifecycle'
  expect(await call('publish', { slug, mode: 'replace', files, notes })).toMatchObject({ revision: 1 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 1, notes })
  expect(await call('get_artefact', { slug })).toMatchObject({ revision: 1, hasNotes: true })
  expect(await call('publish', { slug, mode: 'replace', files, expectedRevision: 1 })).toMatchObject({
    revision: 2,
  })
  expect(
    await call('publish', {
      slug,
      mode: 'merge',
      files: [{ path: 'extra.txt', content: 'extra' }],
      expectedRevision: 2,
    }),
  ).toMatchObject({ revision: 3 })
  expect(
    await call('edit_file', {
      slug,
      path: 'index.html',
      oldText: 'Original',
      newText: 'Edited',
      expectedRevision: 3,
    }),
  ).toMatchObject({ revision: 4 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 4, notes })
  const before = await call('get_artefact', { slug })
  const replacement = { global: 'Replacement', slides: [{ key: 1, body: 'First' }] }
  expect(
    await call('edit_notes', { slug, notes: replacement, expectedRevision: 4, message: 'Change notes' }),
  ).toEqual({ revision: 5 })
  const manifestBefore = await db
    .prepare(`SELECT path, sha256, size, content_type FROM files
    WHERE artefact_id = (SELECT id FROM artefacts WHERE slug = ?) AND revision = 4 ORDER BY path`)
    .bind(slug)
    .all()
  const after = await call('get_artefact', { slug })
  expect(after.files).toEqual(before.files)
  expect(after.url).toEqual(before.url)
  expect(await call('read_file', { slug, path: 'index.html' })).toMatchObject({
    revision: 5,
    text: '<h1>Edited</h1>',
  })
  expect(await call('get_notes', { slug })).toEqual({ revision: 5, notes: replacement })
  const manifestAfter = await db
    .prepare(`SELECT path, sha256, size, content_type FROM files
    WHERE artefact_id = (SELECT id FROM artefacts WHERE slug = ?) AND revision = 5 ORDER BY path`)
    .bind(slug)
    .all()
  expect(manifestAfter.results).toEqual(manifestBefore.results)
  expect(await call('edit_notes', { slug, notes, expectedRevision: 4 })).toMatchObject({
    error: 'conflict',
    currentRevision: 5,
  })
  expect(await call('get_notes', { slug })).toEqual({ revision: 5, notes: replacement })
  expect(await call('edit_notes', { slug, notes: null, expectedRevision: 5 })).toEqual({ revision: 6 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 6, notes: null })
  expect(await call('get_artefact', { slug })).toMatchObject({ hasNotes: false })
  expect(
    await call('edit_notes', {
      slug,
      notes: { global: '  \n', slides: [{ key: 'empty', body: '\t' }] },
      expectedRevision: 6,
    }),
  ).toEqual({ revision: 7 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 7, notes: null })
  expect(await call('restore_revision', { slug, revision: 1 })).toEqual({ revision: 8 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 8, notes })
  expect(await call('restore_revision', { slug, revision: 6 })).toEqual({ revision: 9 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 9, notes: null })
  expect(await call('publish', { slug, mode: 'merge', files, notes, expectedRevision: 9 })).toMatchObject({
    revision: 10,
  })
  expect(
    await call('publish', { slug, mode: 'merge', files, notes: null, expectedRevision: 10 }),
  ).toMatchObject({ revision: 11 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 11, notes: null })

  const { results } = await db
    .prepare(
      "SELECT action, detail_json AS detail FROM audit_log WHERE action IN ('artefact.publish', 'artefact.notes', 'artefact.restore_revision') ORDER BY rowid",
    )
    .all<{ action: string; detail: string }>()
  expect(results.filter((row) => row.action === 'artefact.notes')).toHaveLength(3)
  expect(
    results.filter((row) => row.action === 'artefact.publish').map((row) => JSON.parse(row.detail)),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ revision: 1, hasNotes: true }),
      expect.objectContaining({ revision: 11, hasNotes: false }),
    ]),
  )
  expect(
    results.filter((row) => row.action === 'artefact.restore_revision').map((row) => JSON.parse(row.detail)),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ hasNotes: true }),
      expect.objectContaining({ hasNotes: false }),
    ]),
  )
  expect(JSON.stringify(results)).not.toContain('Private speaker text')
  expect(JSON.stringify(results)).not.toContain('Private slide text')
  expect(JSON.stringify(results)).not.toContain('Replacement')
})

it('restricts notes to internal readers while public and share delivery expose only files', async () => {
  const send = runtime()
  const idp = mockProvider()
  const administrator = await idp.signedIn(send, admin)
  const colleague = await idp.signedIn(send, 'colleague')
  const guest = await idp.signedIn(send, 'external')
  const guestId = await listedId(administrator, '/admin/members', 'external@example.test')
  expect(
    (
      await administrator.post('/admin/members', {
        action: 'affiliation',
        id: guestId,
        affiliation: 'external',
      })
    ).status,
  ).toBe(303)
  const own = forgeTools(send, await apiAccess(administrator))
  const internal = forgeTools(send, await apiAccess(colleague))
  const external = forgeTools(send, await oauthAccess(send, guest))
  const slug = 'notes-access'
  expect(await own('publish', { slug, mode: 'replace', files, notes })).toMatchObject({ revision: 1 })
  expect(await internal('get_notes', { slug })).toEqual({ revision: 1, notes })
  expect(await internal('edit_notes', { slug, notes, expectedRevision: 1 })).toEqual({ revision: 2 })
  expect(await own('set_audience', { slug, internalAccess: 'reader' })).toMatchObject({
    internalAccess: 'reader',
  })
  expect(await internal('get_notes', { slug })).toEqual({ revision: 2, notes })
  expect(await internal('edit_notes', { slug, notes: null, expectedRevision: 2 })).toMatchObject({
    error: 'forbidden',
  })
  expect(await own('set_audience', { slug, internalAccess: 'none' })).toMatchObject({
    internalAccess: 'none',
  })
  expect(await internal('get_notes', { slug })).toMatchObject({ error: 'not_found' })
  expect(await internal('edit_notes', { slug, notes: null, expectedRevision: 2 })).toMatchObject({
    error: 'not_found',
  })
  const share = await own('create_share_link', { slug })
  expect(await own('set_visibility', { slug, visibility: 'public' })).toMatchObject({ visibility: 'public' })
  expect(await external('get_artefact', { slug })).toMatchObject({ visibility: 'public', access: 'reader' })
  expect(await external('get_artefact', { slug })).not.toHaveProperty('hasNotes')
  expect(await external('get_notes', { slug })).toMatchObject({ error: 'forbidden' })
  expect(await external('edit_notes', { slug, notes: null, expectedRevision: 2 })).toMatchObject({
    error: 'forbidden',
  })
  for (const result of [
    await own('list_artefacts'),
    await own('list_revisions', { slug }),
    await own('read_file', { slug, path: 'index.html' }),
    await external('get_artefact', { slug }),
    await external('read_file', { slug, path: 'index.html' }),
  ]) {
    expect(JSON.stringify(result)).not.toContain('Private speaker text')
    expect(JSON.stringify(result)).not.toContain('Private slide text')
  }
  expectEntryBody(await (await send(`${read}/a/${slug}/`)).text(), files[0].content)
  expectEntryBody(await (await send(share.url)).text(), files[0].content)
  expect((await send(`${read}/a/${slug}/notes`)).status).toBe(404)
  expect((await send(`${share.url}notes`)).status).toBe(404)
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'get_notes', arguments: { slug } },
  })
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25',
  }
  expect((await send('/mcp', { method: 'POST', headers, body })).status).toBe(401)
  for (const token of [share.url, new URL(share.url).pathname.split('/').filter(Boolean).at(-1)]) {
    expect(
      (
        await send('/mcp', {
          method: 'POST',
          headers: { ...headers, authorization: `Bearer ${token}` },
          body,
        })
      ).status,
    ).toBe(401)
  }
})

it('validates block, key, slide and UTF-8 limits without committing rejected revisions', async () => {
  const call = await ownerTools(runtime())
  const slug = 'notes-limits'
  expect(await call('publish', { slug, mode: 'replace', files })).toMatchObject({ revision: 1 })
  const invalid = [
    { global: 'x'.repeat(20_001) },
    { slides: [{ key: 'a', body: 'x'.repeat(20_001) }] },
    {
      slides: [
        { key: 'a', body: 'one' },
        { key: 1, body: 'two' },
      ],
    },
    {
      slides: [
        { key: 'a', body: 'one' },
        { key: 'a', body: 'two' },
      ],
    },
    {
      slides: [
        { key: 1, body: 'one' },
        { key: 1, body: 'two' },
      ],
    },
    { slides: [{ key: '', body: 'one' }] },
    { slides: [{ key: 'x'.repeat(101), body: 'one' }] },
    { slides: [{ key: 0, body: 'one' }] },
    { slides: [{ key: 1.5, body: 'one' }] },
    { slides: Array.from({ length: 501 }, (_, i) => ({ key: i + 1, body: 'x' })) },
  ]
  for (const value of invalid) {
    expect(await call('edit_notes', { slug, notes: value, expectedRevision: 1 })).toMatchObject({
      error: 'invalid_input',
    })
  }
  const wide = (count: number) => ({
    slides: Array.from({ length: count }, (_, i) => ({ key: i + 1, body: 'é'.repeat(20_000) })),
  })
  expect(await call('edit_notes', { slug, notes: wide(7), expectedRevision: 1 })).toMatchObject({
    error: 'too_large',
  })
  expect(await call('get_notes', { slug })).toEqual({ revision: 1, notes: null })
  expect(await call('edit_notes', { slug, notes: wide(6), expectedRevision: 1 })).toEqual({ revision: 2 })
  expect(await call('get_notes', { slug })).toEqual({ revision: 2, notes: { global: '', ...wide(6) } })
  const blocks = Array.from({ length: 500 }, (_, i) => ({ key: i + 1, body: 'x' }))
  expect(
    await call('edit_notes', {
      slug,
      notes: { global: 'x'.repeat(20_000), slides: blocks },
      expectedRevision: 2,
    }),
  ).toEqual({ revision: 3 })
  expect(await call('get_notes', { slug })).toEqual({
    revision: 3,
    notes: { global: 'x'.repeat(20_000), slides: blocks },
  })
  expect(
    await call('edit_notes', {
      slug,
      notes: {
        slides: [
          { key: 'x'.repeat(100), body: 'kept' },
          { key: 'blank', body: ' \n' },
        ],
      },
      expectedRevision: 3,
    }),
  ).toEqual({ revision: 4 })
  expect(await call('get_notes', { slug })).toEqual({
    revision: 4,
    notes: { global: '', slides: [{ key: 'x'.repeat(100), body: 'kept' }] },
  })
})

it('purges notes with their artefact and retained revisions', async () => {
  const call = await ownerTools(runtime())
  const slug = 'notes-purge'
  await call('publish', { slug, mode: 'replace', files, notes })
  await call('edit_notes', { slug, notes: { global: 'Another note' }, expectedRevision: 1 })
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
  if (!id) throw new Error('Expected artefact')
  expect(
    (
      await db
        .prepare('SELECT count(*) AS count FROM revision_notes WHERE artefact_id = ?')
        .bind(id)
        .first<{ count: number }>()
    )?.count,
  ).toBe(2)
  expect(await call('delete_artefact', { slug })).toMatchObject({})
  const configured = configuredEnv()
  const config = configuration(configured)
  const member = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?')
    .bind(`${admin}@example.test`)
    .first<Member>()
  if (!config || !member) throw new Error('Expected admin and configuration')
  expect(await purgeArtefact({ env: configured, config }, member, id)).toEqual({ done: true })
  expect(
    (
      await db
        .prepare('SELECT count(*) AS count FROM revision_notes WHERE artefact_id = ?')
        .bind(id)
        .first<{ count: number }>()
    )?.count,
  ).toBe(0)
})
