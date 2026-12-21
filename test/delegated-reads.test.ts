import { beforeEach, describe, expect, it } from 'vitest'
import { hexChecksum } from '../src/core/blobs'
import { roomPages } from '../src/manage/ui/room'
import { artefact, db, grantLocal, grantReference, localGroup } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  groupQueries,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { manage, navigation, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const bytes = new TextEncoder().encode('<p>Synthetic</p>')
const title = 'Visible title'
let hash = ''

beforeEach(async () => {
  hash = hexChecksum(await crypto.subtle.digest('SHA-256', bytes))
  await runtime.env.BLOBS.put(`blobs/${hash}`, bytes)
})

async function document(slug: string, visibility = 'private') {
  const id = await artefact({ slug, visibility, internal: 'none' })
  await db.batch([
    db.prepare(`UPDATE artefacts SET title = ? WHERE id = ?`).bind(title, id),
    db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
        VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
      .bind(id),
    db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?1, 1, 'index.html', ?2, ?3, 'text/html; charset=utf-8')`)
      .bind(id, hash, bytes.byteLength),
    db
      .prepare(`INSERT INTO revision_notes (artefact_id, revision, global_md, slides_json)
        VALUES (?1, 1, 'Speak', '[]')`)
      .bind(id),
  ])
  return id
}

function notes(session: { cookie: string }, slug: string) {
  return roomPages.request(
    new Request(new URL(`/view/${slug}/notes?revision=1`, manage), {
      headers: { ...navigation, ...session, 'Sec-Fetch-Site': 'same-origin' },
    }),
    undefined,
    runtime,
  )
}

async function outcomes() {
  return (await audits()).map(({ detail }) => [detail.operation, detail.outcome])
}

describe('delegated document reads', () => {
  it('reads through a group reference and ignores a local grant', async () => {
    const granted = await document('granted')
    const localOnly = await document('local-only')
    await localGroup('local-team', [])
    await grantLocal(localOnly, 'local-team', 'manager')
    await grantReference(granted, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7', 'local-team'] })
    const bearer = await token('user-9')

    const head = await toolResult(await mcp(bearer, 'get_artefact', { slug: 'granted' }))
    expect(head.isError).toBe(false)
    expect(head.value).toMatchObject({
      title,
      access: 'manager',
      hasNotes: true,
      // A Manager also sees the application groups they may edit (#354), never the local grant.
      audience: { internalAccess: 'none', groups: [{ reference: 'grp-7', access: 'manager' }] },
    })
    expect(head.value).not.toHaveProperty('shareLinks')
    expect(
      await toolResult(await mcp(bearer, 'read_file', { slug: 'granted', path: 'index.html' })),
    ).toMatchObject({
      isError: false,
      value: { text: '<p>Synthetic</p>', revision: 1 },
    })
    expect(await toolResult(await mcp(bearer, 'list_revisions', { slug: 'granted' }))).toMatchObject({
      isError: false,
      value: { revisions: [{ number: 1 }] },
    })
    expect(await toolResult(await mcp(bearer, 'get_notes', { slug: 'granted' }))).toMatchObject({
      isError: false,
      value: { revision: 1, notes: { global: 'Speak', slides: [] } },
    })
    expect(await toolResult(await mcp(bearer, 'get_artefact', { slug: 'local-only' }))).toMatchObject({
      isError: true,
      value: { error: 'not_found' },
    })
    // Only the Manager's detail describes groups, once.
    expect(groupQueries()).toHaveLength(1)
    expect(lookups()).toHaveLength(5)
    expect(await outcomes()).toEqual([
      ['mcp.get_artefact', 'allowed'],
      ['mcp.read_file', 'allowed'],
      ['mcp.list_revisions', 'allowed'],
      ['mcp.get_notes', 'allowed'],
      ['mcp.get_artefact', 'denied'],
    ])
  })

  it('refuses a session when facts change and does not reuse the first decision', async () => {
    await grantReference(await document('session-doc'), 'grp-7', 'manager')
    const session = await signedIn('ada', 'user-ada')
    application.answer = confirm({ groups: ['grp-7'] })
    const page = await visit(session, '/artefacts/session-doc')
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain(title)
    // Only controls backed by delegated operations show (#353, #354).
    expect(html).toContain('Advanced settings')
    expect(html).toContain('value="rename"')
    expect(html).toContain('value="access"')
    expect(html).not.toContain('grantSnapshot')
    expect(html).not.toContain('Restore revision')
    expect(html).not.toContain('Create share link')
    expect(html).not.toContain('forge-detail__preview')
    const spoken = await notes(session, 'session-doc')
    expect(spoken.status).toBe(200)
    expect(await spoken.json()).toMatchObject({ revision: 1 })

    application.answer = confirm({ groups: [] })
    expect((await visit(session, '/artefacts/session-doc')).status).toBe(404)
    const refused = await notes(session, 'session-doc')
    expect(refused.status).toBe(404)
    expect(await refused.json()).toEqual({ error: 'not_found' })
    expect(lookups()).toHaveLength(4)
    expect(new Set(lookups().map(({ body }) => body.operation_id)).size).toBe(4)
    expect(await outcomes()).toEqual([
      ['manage.artefact', 'allowed'],
      ['room.notes', 'allowed'],
      ['manage.artefact', 'denied'],
      ['room.notes', 'denied'],
    ])
  })

  it('reads a public artefact with no grant and hides notes from external facts', async () => {
    await document('open', 'public')
    application.answer = confirm()
    const bearer = await token('user-open')
    const session = await signedIn('bea', 'user-bea')
    expect((await visit(session, '/artefacts/open')).status).toBe(200)
    const internal = await toolResult(await mcp(bearer, 'get_artefact', { slug: 'open' }))
    expect(internal.value).toMatchObject({ access: 'reader', hasNotes: true })
    expect(internal.value.audience).toBeUndefined()

    application.answer = confirm({ affiliation: 'external' })
    const external = await toolResult(await mcp(bearer, 'get_artefact', { slug: 'open' }))
    expect(external.value).toMatchObject({ access: 'reader' })
    expect(external.value.hasNotes).toBeUndefined()
    expect(await toolResult(await mcp(bearer, 'get_notes', { slug: 'open' }))).toMatchObject({
      isError: true,
      value: { error: 'forbidden' },
    })
    expect((await notes(session, 'open')).status).toBe(404)
    expect(await outcomes()).toEqual([
      ['manage.artefact', 'allowed'],
      ['mcp.get_artefact', 'allowed'],
      ['mcp.get_artefact', 'allowed'],
      ['mcp.get_notes', 'denied'],
      ['room.notes', 'denied'],
    ])
  })

  it('answers unavailable without a local fallback', async () => {
    await grantReference(await document('held'), 'grp-7', 'reader')
    application.answer = () => 'fail'
    const bearer = await token('user-held')
    const session = await signedIn('cy', 'user-cy')
    const tool = await toolResult(await mcp(bearer, 'get_artefact', { slug: 'held' }))
    expect(tool).toMatchObject({ isError: true, value: { error: 'unavailable', retryable: true } })
    const page = await visit(session, '/artefacts/held')
    expect(page.status).toBe(503)
    expect(page.headers.get('Retry-After')).toBe('5')
    expect(await page.text()).not.toContain(title)
    const spoken = await notes(session, 'held')
    expect(spoken.status).toBe(503)
    expect(spoken.headers.get('Retry-After')).toBe('5')
    expect(await spoken.json()).toEqual({ error: 'unavailable' })
    expect(lookups()).toHaveLength(3)
    expect(await outcomes()).toEqual([
      ['mcp.get_artefact', 'unavailable'],
      ['manage.artefact', 'unavailable'],
      ['room.notes', 'unavailable'],
    ])
  })
})
