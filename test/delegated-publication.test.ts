import { expect, it } from 'vitest'
import { manageUpload } from '../src/manage/upload'
import { artefact, db } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  token,
  toolResult,
} from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

async function session(subject: string) {
  const bearer = await token(subject)
  await db.prepare("UPDATE members SET status = 'pending' WHERE kind = 'human' AND id != 'founder'").run()
  return bearer
}

const page = { path: 'index.html', content: 'hello' }
const publish = (slug: string, extra: object = {}) => ({
  slug,
  mode: 'replace' as const,
  files: [page],
  ...extra,
})

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function call(bearer: string, name: string, args: object = {}) {
  const before = lookups().length
  const result = await toolResult(await mcp(bearer, name, args))
  expect(lookups()).toHaveLength(before + 1)
  return result
}

async function putUpload(url: string, body: string) {
  const response = await manageUpload(
    new Request(url, { method: 'PUT', body, headers: { 'content-length': String(body.length) } }),
    new URL(url).pathname,
    runtime,
  )
  return response.status
}

function count(sql: string, ...values: string[]) {
  return db
    .prepare(sql)
    .bind(...values)
    .first<number>('n')
}

async function references(subject: string) {
  return count(
    "SELECT count(*) AS n FROM members WHERE kind = 'delegated' AND delegated_subject = ?",
    subject,
  )
}

async function outcomes() {
  return (await audits()).map(({ detail }) => [detail.operation, detail.outcome])
}

it('refuses publication after a prepared upload once facts are withdrawn', async () => {
  const bearer = await session('holder')
  const body = 'hello'
  const prepared = await call(bearer, 'create_uploads', {
    slug: 'draft',
    files: [{ path: 'index.html', size: body.length, sha256: await sha256(body) }],
  })
  const receipt = prepared.value.files[0]
  expect(receipt).toMatchObject({ path: 'index.html', uploadId: expect.any(String), url: expect.any(String) })
  expect(await references('holder')).toBe(1)

  application.answer = confirm({ affiliation: 'external' })
  const lookedUp = lookups().length
  expect(await putUpload(receipt.url, body)).toBe(204)
  expect(lookups()).toHaveLength(lookedUp)
  const refused = await call(bearer, 'publish', {
    slug: 'draft',
    mode: 'replace',
    files: [{ path: 'index.html', uploadId: receipt.uploadId }],
  })
  expect(refused).toMatchObject({ isError: true, value: { error: 'forbidden' } })
  expect(await count("SELECT count(*) AS n FROM artefacts WHERE slug = 'draft'")).toBe(0)
  expect(await count('SELECT count(*) AS n FROM revisions')).toBe(0)
  expect(await references('holder')).toBe(1)
  expect(
    await db.prepare('SELECT state FROM uploads WHERE upload_id = ?').bind(receipt.uploadId).first('state'),
  ).toBe('stored')
  expect(await count("SELECT count(*) AS n FROM audit_log WHERE action = 'artefact.publish'")).toBe(0)

  const outsider = await session('outsider')
  const bare = await call(outsider, 'publish', publish('other'))
  expect(bare).toMatchObject({ isError: true, value: { error: 'forbidden' } })
  expect(await references('outsider')).toBe(0)
  expect(await outcomes()).toEqual([
    ['mcp.create_uploads', 'allowed'],
    ['mcp.publish', 'denied'],
    ['mcp.publish', 'denied'],
  ])
})

it('publishes, consumes an upload, edits, restores and notes under one lookup each', async () => {
  const bearer = await session('author')
  const created = await call(bearer, 'publish', publish('draft', { message: 'first' }))
  expect(created).toMatchObject({ isError: false, value: { revision: 1 } })
  expect(
    await db
      .prepare(`SELECT m.kind, m.delegated_subject AS subject FROM artefacts a
        JOIN members m ON m.id = a.owner_id WHERE a.slug = 'draft'`)
      .first(),
  ).toEqual({ kind: 'delegated', subject: 'author' })

  const body = 'bytes'
  const prepared = await call(bearer, 'create_uploads', {
    slug: 'draft',
    files: [{ path: 'asset.bin', size: body.length, sha256: await sha256(body) }],
  })
  const receipt = prepared.value.files[0]
  expect(await putUpload(receipt.url, body)).toBe(204)
  const consumed = await call(bearer, 'publish', {
    slug: 'draft',
    mode: 'merge',
    expectedRevision: 1,
    files: [{ path: 'asset.bin', uploadId: receipt.uploadId }],
  })
  expect(consumed).toMatchObject({ isError: false, value: { revision: 2 } })
  expect(
    await db.prepare('SELECT state FROM uploads WHERE upload_id = ?').bind(receipt.uploadId).first('state'),
  ).toBe('consumed')

  expect(
    await call(bearer, 'edit_file', {
      slug: 'draft',
      path: 'index.html',
      oldText: 'hello',
      newText: 'world',
      expectedRevision: 2,
    }),
  ).toMatchObject({ isError: false, value: { revision: 3 } })
  expect(await call(bearer, 'restore_revision', { slug: 'draft', revision: 1 })).toMatchObject({
    isError: false,
    value: { revision: 4 },
  })
  expect(
    await call(bearer, 'edit_notes', {
      slug: 'draft',
      notes: { global: 'Speak' },
      expectedRevision: 4,
    }),
  ).toMatchObject({ isError: false, value: { revision: 5 } })
  expect(await db.prepare('SELECT global_md FROM revision_notes WHERE revision = 5').first('global_md')).toBe(
    'Speak',
  )
  expect(await outcomes()).toEqual([
    ['mcp.publish', 'allowed'],
    ['mcp.create_uploads', 'allowed'],
    ['mcp.publish', 'allowed'],
    ['mcp.edit_file', 'allowed'],
    ['mcp.restore_revision', 'allowed'],
    ['mcp.edit_notes', 'allowed'],
  ])
})

it('records an unavailable lookup and writes nothing', async () => {
  const bearer = await session('author')
  application.answer = () => 'fail'
  const refused = await call(bearer, 'publish', publish('held'))
  expect(refused).toMatchObject({ isError: true, value: { error: 'unavailable', retryable: true } })
  expect(await count('SELECT count(*) AS n FROM artefacts')).toBe(0)
  expect(await references('author')).toBe(0)
  expect(await outcomes()).toEqual([['mcp.publish', 'unavailable']])
})

it('writes nothing once the slug changed hands or was freed during the lookup', async () => {
  const bearer = await session('user-slug')
  expect(await call(bearer, 'publish', publish('draft'))).toMatchObject({ isError: false })
  const total = () => count('SELECT (SELECT count(*) FROM revisions) + (SELECT count(*) FROM comments) AS n')
  const calls: [string, object][] = [
    ['publish', publish('draft')],
    ['publish', publish('draft', { expectedRevision: 1 })],
    [
      'edit_file',
      { slug: 'draft', path: 'index.html', oldText: 'hello', newText: 'world', expectedRevision: 1 },
    ],
    ['restore_revision', { slug: 'draft', revision: 1 }],
    ['edit_notes', { slug: 'draft', notes: { global: 'Speak' }, expectedRevision: 1 }],
    ['add_comment', { slug: 'draft', body: 'Late' }],
  ]
  const move = (from: string, to: string) =>
    db.prepare('UPDATE artefacts SET slug = ?2 WHERE slug = ?1').bind(from, to)
  for (const [index, [name, args]] of calls.entries()) {
    expect(await call(bearer, 'publish', publish(`other-${index}`))).toMatchObject({ isError: false })
    const error = name === 'publish' ? 'conflict' : 'not_found'
    const before = await total()
    // The slug is freed, then the document returns and another takes its place.
    for (const successor of [false, true]) {
      application.during = async () => {
        application.during = undefined
        await move('draft', `moved-${index}`).run()
        if (successor) await move(`other-${index}`, 'draft').run()
      }
      const refused = await call(bearer, name, args)
      expect([name, successor, refused]).toMatchObject([name, successor, { value: { error } }])
      expect([name, successor, await total()]).toEqual([name, successor, before])
      if (!successor) await move(`moved-${index}`, 'draft').run()
    }
  }
  // A slug free on arrival takes a first revision only, whatever revision the call expects.
  expect(await call(bearer, 'publish', publish('later'))).toMatchObject({ value: { revision: 1 } })
  for (const expectedRevision of [undefined, 0, 1]) {
    application.during = async () => {
      application.during = undefined
      await move('later', 'fresh').run()
    }
    const late = await call(bearer, 'publish', publish('fresh', { expectedRevision }))
    expect([expectedRevision, late]).toMatchObject([expectedRevision, { value: { error: 'conflict' } }])
    await move('fresh', 'later').run()
  }
  await move('later', 'fresh').run()
  expect(await call(bearer, 'publish', publish('fresh'))).toMatchObject({ value: { revision: 2 } })
  expect(await call(bearer, 'publish', publish('new', { expectedRevision: 0 }))).toMatchObject({
    value: { revision: 1 },
  })
})

it('answers alike for a hidden document and for one replaced by another hidden one', async () => {
  const bearer = await session('user-outside')
  await artefact({ slug: 'hidden', internal: 'none' })
  await artefact({ slug: 'hidden-too', internal: 'none' })
  const slug = 'hidden'
  const id = crypto.randomUUID()
  const calls: [string, object][] = [
    ['publish', publish(slug)],
    ['publish', publish(slug, { expectedRevision: 1 })],
    ['edit_file', { slug, path: 'index.html', oldText: 'a', newText: 'b', expectedRevision: 1 }],
    ['restore_revision', { slug, revision: 1 }],
    ['get_notes', { slug }],
    ['edit_notes', { slug, notes: { global: 'Speak' }, expectedRevision: 1 }],
    ['list_comments', { slug }],
    ['add_comment', { slug, body: 'Late' }],
    ['reply_comment', { slug, id, body: 'Late' }],
    ['delete_comment', { slug, id }],
  ]
  for (const [name, args] of calls) {
    const stable = await call(bearer, name, args)
    application.during = async () => {
      application.during = undefined
      await db.batch([
        db.prepare("UPDATE artefacts SET slug = 'swap' WHERE slug = 'hidden'"),
        db.prepare("UPDATE artefacts SET slug = 'hidden' WHERE slug = 'hidden-too'"),
        db.prepare("UPDATE artefacts SET slug = 'hidden-too' WHERE slug = 'swap'"),
      ])
    }
    expect([name, await call(bearer, name, args)]).toEqual([name, stable])
    expect(stable.isError).toBe(true)
  }
  const outcome = await outcomes()
  for (const [index] of calls.entries()) expect(outcome[2 * index + 1]).toEqual(outcome[2 * index])
})

it('reports a revision conflict without writing', async () => {
  const bearer = await session('author')
  expect(await call(bearer, 'publish', publish('draft'))).toMatchObject({ value: { revision: 1 } })
  const conflicted = await call(bearer, 'publish', publish('draft', { expectedRevision: 0 }))
  expect(conflicted).toMatchObject({ isError: true, value: { error: 'conflict' } })
  expect(
    await db.prepare("SELECT current_revision FROM artefacts WHERE slug = 'draft'").first('current_revision'),
  ).toBe(1)
  expect(await outcomes()).toEqual([
    ['mcp.publish', 'allowed'],
    ['mcp.publish', 'failed'],
  ])
})

it('refuses delegated group lists and allows only a manager to set internal access', async () => {
  const bearer = await session('author')
  await artefact({ slug: 'shared', internal: 'editor' })
  const groups = await call(
    bearer,
    'publish',
    publish('shared', { audience: { groups: [] }, expectedRevision: 1 }),
  )
  expect(groups).toMatchObject({
    isError: true,
    value: { error: 'invalid_input', message: 'Group grants change through the audience operation' },
  })
  const editor = await call(bearer, 'publish', publish('shared', { audience: { internalAccess: 'reader' } }))
  expect(editor).toMatchObject({ isError: true, value: { error: 'forbidden' } })
  expect(await references('author')).toBe(0)
  expect(
    await db
      .prepare("SELECT current_revision FROM artefacts WHERE slug = 'shared'")
      .first('current_revision'),
  ).toBe(1)

  application.answer = confirm({ administration: { global: true, scopes: [] } })
  const manager = await call(bearer, 'publish', {
    ...publish('shared', { expectedRevision: 1 }),
    audience: { internalAccess: 'reader' },
  })
  expect(manager).toMatchObject({
    isError: false,
    value: { revision: 2, audience: { internalAccess: 'reader' } },
  })
  const audience = await db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'artefact.audience'")
    .first<string>('detail_json')
  const detail = JSON.parse(String(audience))
  expect(detail.before.groups).toEqual(detail.after.groups)
  expect(detail.after.internalAccess).toBe('reader')

  const again = await call(
    bearer,
    'publish',
    publish('shared', { audience: { groups: [{ group: 'team', access: 'reader' }] } }),
  )
  expect(again).toMatchObject({
    isError: true,
    value: { error: 'invalid_input', message: 'Group grants change through the audience operation' },
  })
  expect(
    await db
      .prepare("SELECT current_revision FROM artefacts WHERE slug = 'shared'")
      .first('current_revision'),
  ).toBe(2)
  expect((await outcomes()).map(([, outcome]) => outcome)).toEqual(['failed', 'denied', 'allowed', 'failed'])
})

it('lets an actor without grants read a public artefact but not publish it', async () => {
  const bearer = await session('reader')
  application.answer = confirm({ affiliation: 'external' })
  await artefact({ slug: 'open', visibility: 'public', internal: 'none' })
  const listed = await call(bearer, 'list_artefacts')
  expect(listed.value.artefacts.map(({ slug }: { slug: string }) => slug)).toEqual(['open'])
  const refused = await call(bearer, 'publish', publish('open'))
  expect(refused).toMatchObject({ isError: true, value: { error: 'forbidden' } })
  expect(
    await db.prepare("SELECT current_revision FROM artefacts WHERE slug = 'open'").first('current_revision'),
  ).toBe(1)
  expect(await references('reader')).toBe(0)
  expect(await outcomes()).toEqual([
    ['mcp.list_artefacts', 'allowed'],
    ['mcp.publish', 'denied'],
  ])
})
