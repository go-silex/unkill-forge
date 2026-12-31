import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hexChecksum } from '../src/core/blobs'
import { maintain } from '../src/core/maintenance'
import { pagePreviewMs } from '../src/core/page-previews'
import { galleryPreview } from '../src/gallery-preview'
import { artefact, db, grantLocal, grantReference, localGroup } from './actor-projection-helpers'
import {
  admit,
  application,
  confirm,
  environment,
  holding,
  lookups,
  runtime,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()
beforeEach(() => {
  application.answer = confirm(holding('reader'))
})
afterEach(() => vi.restoreAllMocks())

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 7])
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 9])
const generatedJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 5])
const imageRequest = {
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Dest': 'image',
  'Sec-Fetch-Mode': 'no-cors',
}

async function revision(id: string, number = 1, cover?: { path: string; type: string; bytes: Uint8Array }) {
  const statements = [
    db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
        VALUES (?, ?, 'founder', 1, 'Seed')`)
      .bind(id, number),
  ]
  if (cover) {
    const sha = hexChecksum(await crypto.subtle.digest('SHA-256', cover.bytes))
    await runtime.env.BLOBS.put(`blobs/${sha}`, cover.bytes)
    statements.push(
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(id, number, cover.path, sha, cover.bytes.byteLength, cover.type),
    )
  }
  await db.batch(statements)
}

// A document readable by the rank of its context, with a publisher cover, a generated cover or none.
async function document(slug: string, cover: 'publisher' | 'generated' | 'none', options = {}) {
  const id = await artefact({ slug, ...options })
  await revision(id, 1, cover === 'publisher' ? { path: 'og.png', type: 'image/png', bytes: png } : undefined)
  if (cover === 'generated') await generated(id, 1)
  return id
}

function generated(id: string, number: number) {
  return db
    .prepare(`INSERT INTO generated_covers (artefact_id, revision, retry_at, jpeg) VALUES (?, ?, NULL, ?)`)
    .bind(id, number, generatedJpeg)
    .run()
}

// The cover addresses a Manage page rendered, in document order.
async function covers(session: { cookie: string }, path = '/artefacts', target = runtime) {
  const response = await visit(session, path, {}, target)
  expect(response.status).toBe(200)
  const html = await response.text()
  return [...html.matchAll(/<img[^>]*src="(\/_forge\/preview\/[^"]+)"[^>]*>/g)].map(([tag, src]) => ({
    src,
    lazy: tag.includes('loading="lazy"'),
  }))
}

async function addresses(session: { cookie: string }, path?: string) {
  return (await covers(session, path)).map(({ src }) => src)
}

function image(
  session: { cookie: string } | null,
  src: string,
  headers: Record<string, string> = imageRequest,
) {
  const url = new URL(src, manage)
  return galleryPreview(
    new Request(url, { headers: { ...headers, ...(session ?? {}) } }),
    url,
    runtime,
    'member',
  )
}

async function bytes(response: Response) {
  expect(response.status).toBe(200)
  return new Uint8Array(await response.arrayBuffer())
}

const stored = async () => {
  const { results } = await db
    .prepare('SELECT * FROM page_previews ORDER BY artefact_id')
    .all<Record<string, unknown>>()
  return results
}

describe('delegated page previews', () => {
  it('binds every cover of one catalogue page to its single decision', async () => {
    const alice = await signedIn('alice', 'user-alice')
    await document('publisher', 'publisher', { at: 3 })
    await document('generated', 'generated', { at: 2 })
    await document('uncovered', 'none', { at: 1 })

    const page = await covers(alice)
    expect(lookups()).toHaveLength(1)
    expect(page).toHaveLength(2)
    expect(page.every(({ lazy }) => lazy)).toBe(true)
    const [publisher, generatedCover] = page.map(({ src }) => src)
    expect(publisher).toMatch(/^\/_forge\/preview\/publisher\?use=[\w-]{43}$/)
    expect(generatedCover).toMatch(/^\/_forge\/preview\/generated\?use=[\w-]{43}$/)

    // Only hashes and the binding are stored: no bearer value, no application fact.
    const rows = await stored()
    expect(rows).toHaveLength(2)
    const operationId = application.calls[0].body.operation_id
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        [
          'artefact_id',
          'expires_at',
          'generated',
          'operation_id',
          'revision',
          'session_hash',
          'token_hash',
        ].sort(),
      )
      expect(row.operation_id).toBe(operationId)
      expect(row.revision).toBe(1)
      expect(JSON.stringify(row)).not.toContain(new URL(publisher, manage).searchParams.get('use'))
    }

    const first = await image(alice, publisher)
    expect(first.headers.get('Content-Type')).toBe('image/png')
    expect(first.headers.get('Content-Disposition')).toBe('attachment')
    expect(first.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await bytes(first)).toEqual(png)
    const second = await image(alice, generatedCover)
    expect(second.headers.get('Content-Type')).toBe('image/jpeg')
    expect(await bytes(second)).toEqual(generatedJpeg)
    // No lookup per image, and each continuation answers once.
    expect(lookups()).toHaveLength(1)
    expect((await image(alice, publisher)).status).toBe(404)
    expect((await image(alice, generatedCover)).status).toBe(404)
    expect(await stored()).toEqual([])
  })

  it('gives the folder cards of a page their own addresses, each usable once', async () => {
    const foldered = admit({
      ...environment,
      CATALOGUE_FACETS: JSON.stringify([
        { prefix: 'client-', label: { en: 'Clients', fr: 'Clients' }, folders: true },
      ]),
    })
    const id = await document('shared-plan', 'publisher')
    await db.batch(
      ['client-acme', 'client-beta'].map((tag) =>
        db.prepare('INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, ?)').bind(id, tag),
      ),
    )
    const alice = await signedIn('alice', 'alice')
    // The latest document of both folders, then the document itself.
    const shown = await covers(alice, '/artefacts', foldered)
    expect(new Set(shown.map(({ src }) => src)).size).toBe(3)
    for (const { src } of shown) expect(await bytes(await image(alice, src))).toEqual(png)
    expect(await stored()).toEqual([])
  })

  it('shows the cover on the document detail and replaces it on reload', async () => {
    const alice = await signedIn('alice', 'user-alice')
    await document('detail', 'publisher')
    const [first] = await addresses(alice, '/artefacts/detail')
    expect(first).toMatch(/^\/_forge\/preview\/detail\?use=/)
    expect(await bytes(await image(alice, first))).toEqual(png)
    const [reload] = await addresses(alice, '/artefacts/detail')
    expect(reload).not.toBe(first)
    expect(lookups()).toHaveLength(2)
    expect((await image(alice, first)).status).toBe(404)
    expect(await bytes(await image(alice, reload))).toEqual(png)
  })

  it('answers until just before 60 seconds after the decision, never at or after it', async () => {
    const alice = await signedIn('alice', 'user-alice')
    await document('crossing', 'publisher', { at: 4 })
    await document('a', 'publisher', { at: 3 })
    await document('b', 'publisher', { at: 2 })
    await document('c', 'publisher', { at: 1 })
    const issued = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(issued)
    const [crossing, a, b, c] = await addresses(alice)
    expect(pagePreviewMs).toBe(60_000)
    expect(new Set((await stored()).map(({ expires_at }) => expires_at))).toEqual(new Set([issued + 60_000]))

    // A claim received at 59 999 ms whose delete completes at 60 000 ms is refused, and used.
    let clock = issued + 59_999
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const prepare = db.prepare.bind(db)
    const claim = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql)
      if (!sql.startsWith('DELETE FROM page_previews')) return statement
      return Object.assign(Object.create(statement), {
        bind: (...values: unknown[]) =>
          Object.assign(Object.create(statement), {
            first: async () => {
              const row = await statement.bind(...values).first()
              clock = issued + 60_000
              return row
            },
          }),
      })
    })
    expect((await image(alice, crossing)).status).toBe(404)
    claim.mockRestore()
    expect(await stored()).toHaveLength(3)

    vi.spyOn(Date, 'now').mockReturnValue(issued + 59_999)
    expect(await bytes(await image(alice, a))).toEqual(png)
    vi.spyOn(Date, 'now').mockReturnValue(issued + 60_000)
    expect((await image(alice, b)).status).toBe(404)
    vi.spyOn(Date, 'now').mockReturnValue(issued + 60_001)
    expect((await image(alice, c)).status).toBe(404)
    // A refresh asks for a new decision.
    const [fresh] = await addresses(alice)
    expect(await bytes(await image(alice, fresh))).toEqual(png)
  })

  it('answers simultaneous uses of one continuation at most once', async () => {
    const alice = await signedIn('alice', 'user-alice')
    await document('race', 'publisher')
    const [src] = await addresses(alice)
    const answers = await Promise.all(Array.from({ length: 6 }, () => image(alice, src)))
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404, 404, 404, 404, 404])
  })

  it('grants nothing to the URL alone, another session, an ended session or a non-image request', async () => {
    const alice = await signedIn('alice', 'user-alice')
    const bob = await signedIn('bob', 'user-bob')
    await document('private', 'publisher')
    const [src] = await addresses(alice)

    expect((await image(null, src)).status).toBe(404)
    expect((await image(bob, src)).status).toBe(404)
    const others: Record<string, string>[] = [
      { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' },
      { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors' },
      { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors' },
      {},
    ]
    for (const headers of others) expect((await image(alice, src, headers)).status).toBe(404)
    const tokenOnly = new URL(src, manage)
    tokenOnly.searchParams.set('use', 'x'.repeat(43))
    expect((await image(alice, tokenOnly.pathname + tokenOnly.search)).status).toBe(404)
    // A session due for revalidation gets nothing, and an image never starts a login.
    const validated = await db
      .prepare(`SELECT validated_at FROM sessions WHERE member_id = 'alice'`)
      .first('validated_at')
    await db.prepare(`UPDATE sessions SET validated_at = 0 WHERE member_id = 'alice'`).run()
    expect((await image(alice, src)).status).toBe(404)
    expect(await db.prepare('SELECT count(*) AS n FROM login_flows').first('n')).toBe(0)
    await db.prepare(`UPDATE sessions SET validated_at = ? WHERE member_id = 'alice'`).bind(validated).run()
    // None of those refusals used it.
    expect(await stored()).toHaveLength(1)

    // An ended session cannot use the page's covers.
    await db.prepare(`UPDATE sessions SET revoked_at = 1 WHERE member_id = 'alice'`).run()
    expect((await image(alice, src)).status).toBe(404)
    expect(lookups()).toHaveLength(1)
  })

  it('finishes the decided cover after a withdrawal, and the next page decides again', async () => {
    const alice = await signedIn('alice', 'user-alice')
    const granted = await artefact({ slug: 'granted' })
    await revision(granted, 1, { path: 'og.png', type: 'image/png', bytes: png })
    await grantReference(granted, 'grp-1', 'reader')
    // A local grant never selects a delegated cover.
    await localGroup('local-team', ['alice'])
    const localOnly = await artefact({ slug: 'local-only' })
    await revision(localOnly, 1, { path: 'og.png', type: 'image/png', bytes: png })
    await grantLocal(localOnly, 'local-team', 'manager')
    application.answer = confirm({ groups: ['grp-1', 'local-team'] })

    const [src, ...others] = await addresses(alice)
    expect(others).toEqual([])
    expect(src).toMatch(/^\/_forge\/preview\/granted\?/)
    application.answer = confirm({ groups: [] })
    expect(await bytes(await image(alice, src))).toEqual(png)
    expect(lookups()).toHaveLength(1)
    expect(await addresses(alice)).toEqual([])
    expect(await stored()).toEqual([])
  })

  it('refuses a deleted document, a renamed one and a later revision without serving another cover', async () => {
    const alice = await signedIn('alice', 'user-alice')
    const deleted = await document('deleted', 'publisher', { at: 3 })
    const renamed = await document('renamed', 'publisher', { at: 2 })
    const changed = await document('changed', 'publisher', { at: 1 })
    const [deletedSrc, renamedSrc, changedSrc] = await addresses(alice)

    await db.prepare('UPDATE artefacts SET deleted_at = 1 WHERE id = ?').bind(deleted).run()
    expect((await image(alice, deletedSrc)).status).toBe(404)
    await db.prepare(`UPDATE artefacts SET slug = 'moved' WHERE id = ?`).bind(renamed).run()
    expect((await image(alice, renamedSrc)).status).toBe(404)
    await revision(changed, 2, { path: 'og.jpg', type: 'image/jpeg', bytes: jpeg })
    await db.prepare('UPDATE artefacts SET current_revision = 2 WHERE id = ?').bind(changed).run()
    expect((await image(alice, changedSrc)).status).toBe(404)
    // Refusals still used each continuation: a restored state does not revive it.
    await db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(deleted).run()
    expect((await image(alice, deletedSrc)).status).toBe(404)

    // The next page decides R+1 and shows its own cover.
    const next = (await addresses(alice)).find((src) => src.startsWith('/_forge/preview/changed?'))
    if (!next) throw new Error('Expected the new revision cover')
    expect(await bytes(await image(alice, next))).toEqual(jpeg)
    const { revision: bound } = (await stored()).find(({ artefact_id }) => artefact_id === changed) ?? {}
    expect(bound).toBeUndefined()
  })

  it('keeps the cover order and raster validation, and never adds a cover captured after the decision', async () => {
    const alice = await signedIn('alice', 'user-alice')
    const ordered = await artefact({ slug: 'ordered', at: 2 })
    await revision(ordered, 1, { path: 'og.png', type: 'image/png', bytes: png })
    // `og.jpg` comes first but its bytes are not a JPEG: delivery falls through to `og.png`.
    const sha = hexChecksum(await crypto.subtle.digest('SHA-256', png))
    await db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?, 1, 'og.jpg', ?, ?, 'image/jpeg')`)
      .bind(ordered, sha, png.byteLength)
      .run()
    const invalid = await artefact({ slug: 'invalid', at: 1 })
    await revision(invalid)
    await db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?, 1, 'og.jpg', ?, ?, 'image/jpeg')`)
      .bind(invalid, sha, png.byteLength)
      .run()
    const [orderedSrc, invalidSrc] = await addresses(alice)
    expect(await bytes(await image(alice, orderedSrc))).toEqual(png)
    // The generated JPEG was not part of the decision for `invalid`.
    await generated(invalid, 1)
    expect((await image(alice, invalidSrc)).status).toBe(404)
  })

  it('decides each catalogue page, including one loaded for infinite scroll', async () => {
    const alice = await signedIn('alice', 'user-alice')
    for (let at = 1; at <= 51; at++) await document(`doc-${String(at).padStart(2, '0')}`, 'generated', { at })
    const response = await visit(alice, '/artefacts')
    const html = await response.text()
    const first = [...html.matchAll(/src="(\/_forge\/preview\/[^"]+)"/g)].map(([, src]) => src)
    const next = html.match(/href="(\/artefacts\?[^"]*cursor=[^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
    if (!next) throw new Error('Expected a next page')
    const second = await addresses(alice, next)
    expect(first).toHaveLength(50)
    expect(second).toEqual([expect.stringMatching(/^\/_forge\/preview\/doc-01\?use=/)])
    expect(lookups()).toHaveLength(2)
    const operations = new Set((await stored()).map(({ operation_id }) => operation_id))
    expect(operations.size).toBe(2)
    expect(await bytes(await image(alice, second[0]))).toEqual(generatedJpeg)
    expect(await bytes(await image(alice, first[49]))).toEqual(generatedJpeg)
  })

  it('purges expired continuations in bounded pages, on issue and in maintenance', async () => {
    const alice = await signedIn('alice', 'user-alice')
    const id = await document('purged', 'publisher')
    const now = Date.now()
    await db
      .prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 450)
        INSERT INTO page_previews (token_hash, session_hash, operation_id, artefact_id, revision, generated, expires_at)
        SELECT 'expired-' || i, 'session', 'op', ?1, 1, 0, ?2 - i FROM n`)
      .bind(id, now)
      .run()
    const count = async () =>
      (await db.prepare('SELECT count(*) AS n FROM page_previews').first<number>('n')) ?? 0
    await addresses(alice)
    // One page issues one row and purges at most 200 expired ones.
    expect(await count()).toBe(450 - 200 + 1)
    await maintain(runtime, now)
    expect(await count()).toBe(450 - 200 - 128 + 1)
    await maintain(runtime, now)
    expect(await count()).toBe(1)
  })
})
