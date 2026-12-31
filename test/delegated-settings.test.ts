import { describe, expect, it } from 'vitest'
import { adminPages } from '../src/manage/ui/admin-pages'
import { artefact, db, grantLocal, grantReference, localGroup } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { location, manage, navigation, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

// A live document with one revision, so a rename can resolve its entry page.
async function document(slug: string, visibility = 'private') {
  const id = await artefact({ slug, visibility })
  await db.batch([
    db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
        VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
      .bind(id),
    db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?1, 1, 'index.html', ?2, 1, 'text/html')`)
      .bind(id, '0'.repeat(64)),
  ])
  return id
}

function post(session: { cookie: string }, path: string, fields: Record<string, string>) {
  return visit(session, path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
    body: new URLSearchParams(fields).toString(),
  })
}

async function outcomes() {
  return (await audits()).map(({ detail }) => [detail.operation, detail.outcome])
}

async function changes(id: string) {
  const { results } = await db
    .prepare(`SELECT action, member_id FROM audit_log WHERE artefact_id = ? ORDER BY rowid`)
    .bind(id)
    .all<{ action: string; member_id: string }>()
  return results
}

async function state(id: string) {
  return db
    .prepare(`SELECT slug, visibility, deleted_at AS deletedAt,
        (SELECT group_concat(tag) FROM artefact_tags WHERE artefact_id = a.id) AS tags
      FROM artefacts a WHERE id = ?`)
    .bind(id)
    .first<{ slug: string; visibility: string; deletedAt: number | null; tags: string | null }>()
}

const references = async () =>
  (await db.prepare(`SELECT count(*) AS n FROM members WHERE kind = 'delegated'`).first<number>('n')) ?? 0

describe('delegated document settings over MCP', () => {
  it('changes visibility, title, tags, slug, archiving and deletion with each call’s facts', async () => {
    const id = await document('managed')
    await grantReference(id, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7'] })
    const bearer = await token('user-7')

    expect(
      await toolResult(await mcp(bearer, 'set_visibility', { slug: 'managed', visibility: 'public' })),
    ).toEqual({ isError: false, value: { visibility: 'public' } })
    // An unchanged visibility succeeds and writes nothing.
    expect(
      await toolResult(await mcp(bearer, 'set_visibility', { slug: 'managed', visibility: 'public' })),
    ).toEqual({ isError: false, value: { visibility: 'public' } })
    expect(
      await toolResult(await mcp(bearer, 'set_artefact_tags', { slug: 'managed', tags: ['alpha'] })),
    ).toEqual({ isError: false, value: { tags: ['alpha'] } })
    const updatedAt = await db
      .prepare('SELECT updated_at FROM artefacts WHERE id = ?')
      .bind(id)
      .first<number>('updated_at')
    expect(
      await toolResult(
        await mcp(bearer, 'set_artefact_title', {
          slug: 'managed',
          title: 'Corrected',
          id,
          expectedUpdatedAt: updatedAt,
        }),
      ),
    ).toEqual({ isError: false, value: { title: 'Corrected' } })
    expect(
      await toolResult(await mcp(bearer, 'set_artefact_archived', { slug: 'managed', archived: true })),
    ).toEqual({ isError: false, value: { archived: true } })
    expect(await toolResult(await mcp(bearer, 'list_artefacts'))).toMatchObject({ value: { artefacts: [] } })
    const renamed = await toolResult(
      await mcp(bearer, 'rename_artefact', { slug: 'managed', newSlug: 'moved' }),
    )
    expect(renamed).toMatchObject({ isError: false, value: { url: expect.stringContaining('/a/moved/') } })
    expect(await toolResult(await mcp(bearer, 'delete_artefact', { slug: 'moved' }))).toEqual({
      isError: false,
      value: {},
    })

    expect(await state(id)).toMatchObject({ slug: 'moved', visibility: 'public', tags: 'alpha' })
    expect((await state(id))?.deletedAt).not.toBeNull()
    // Every change is attributed to the one delegated reference, never to the token's local row.
    const recorded = await changes(id)
    expect(recorded.map(({ action }) => action)).toEqual([
      'artefact.visibility',
      'artefact.tags',
      'artefact.title',
      'artefact.archive',
      'artefact.rename',
      'artefact.delete',
    ])
    expect(new Set(recorded.map(({ member_id }) => member_id)).size).toBe(1)
    expect(recorded[0].member_id).toMatch(/^delegated:/)
    const redirect = await db
      .prepare(`SELECT created_by FROM redirects WHERE from_prefix = '/a/managed/'`)
      .first<string>('created_by')
    expect(redirect).toBe(recorded[0].member_id)
    expect(lookups()).toHaveLength(8)
    expect(new Set(lookups().map(({ body }) => body.operation_id)).size).toBe(8)
    expect(await outcomes()).toEqual([
      ['mcp.set_visibility', 'allowed'],
      ['mcp.set_visibility', 'allowed'],
      ['mcp.set_artefact_tags', 'allowed'],
      ['mcp.set_artefact_title', 'allowed'],
      ['mcp.set_artefact_archived', 'allowed'],
      ['mcp.list_artefacts', 'allowed'],
      ['mcp.rename_artefact', 'allowed'],
      ['mcp.delete_artefact', 'allowed'],
    ])
  })

  it('refuses with the facts, ignores local grants and writes nothing', async () => {
    const editable = await document('editable')
    await grantReference(editable, 'grp-7', 'editor')
    const local = await document('local-only')
    await localGroup('local-team', [])
    await grantLocal(local, 'local-team', 'manager')
    application.answer = confirm({ groups: ['grp-7', 'local-team'] })
    const bearer = await token('user-8')

    for (const [name, args] of [
      ['set_visibility', { slug: 'editable', visibility: 'public' }],
      ['rename_artefact', { slug: 'editable', newSlug: 'taken-over' }],
      ['set_artefact_archived', { slug: 'editable', archived: true }],
      ['delete_artefact', { slug: 'editable' }],
    ] as const)
      expect(await toolResult(await mcp(bearer, name, args))).toMatchObject({
        isError: true,
        value: { error: 'forbidden' },
      })
    expect(
      await toolResult(await mcp(bearer, 'set_artefact_tags', { slug: 'local-only', tags: ['x'] })),
    ).toMatchObject({ isError: true, value: { error: 'not_found' } })

    expect(await state(editable)).toMatchObject({ slug: 'editable', visibility: 'private', deletedAt: null })
    expect(await state(local)).toMatchObject({ tags: null })
    expect(await changes(editable)).toEqual([])
    expect(await references()).toBe(0)
    expect(await outcomes()).toEqual([
      ['mcp.set_visibility', 'denied'],
      ['mcp.rename_artefact', 'denied'],
      ['mcp.set_artefact_archived', 'denied'],
      ['mcp.delete_artefact', 'denied'],
      ['mcp.set_artefact_tags', 'denied'],
    ])
  })

  it('answers unavailable and sees a withdrawal or a revoked credential at the next call', async () => {
    const id = await document('held')
    await grantReference(id, 'grp-7', 'manager')
    const bearer = await token('user-9')
    application.answer = () => 'fail'
    expect(await toolResult(await mcp(bearer, 'delete_artefact', { slug: 'held' }))).toMatchObject({
      isError: true,
      value: { error: 'unavailable', retryable: true },
    })
    application.answer = confirm({ groups: ['grp-7'] })
    expect(
      await toolResult(await mcp(bearer, 'set_artefact_tags', { slug: 'held', tags: ['kept'] })),
    ).toMatchObject({ isError: false })
    application.answer = confirm({ groups: [] })
    expect(
      await toolResult(await mcp(bearer, 'set_artefact_tags', { slug: 'held', tags: ['lost'] })),
    ).toMatchObject({ isError: true, value: { error: 'not_found' } })

    application.answer = confirm({ groups: ['grp-7'] })
    // A revoked token is no longer accepted: the call ends before any lookup or write.
    await db.prepare('UPDATE api_tokens SET revoked_at = 1').run()
    expect((await mcp(bearer, 'delete_artefact', { slug: 'held' })).status).not.toBe(200)

    expect(await state(id)).toMatchObject({ tags: 'kept', deletedAt: null })
    expect(lookups()).toHaveLength(3)
    expect(await outcomes()).toEqual([
      ['mcp.delete_artefact', 'unavailable'],
      ['mcp.set_artefact_tags', 'allowed'],
      ['mcp.set_artefact_tags', 'denied'],
    ])
  })
})

describe('writes decided during a lookup', () => {
  it('refuses an MCP call whose slug another document took during the lookup', async () => {
    const original = await document('swap')
    await grantReference(original, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7'] })
    const bearer = await token('user-swap')
    let replacement = ''
    application.during = async () => {
      application.during = undefined
      await db.prepare("UPDATE artefacts SET slug = 'swapped-out' WHERE id = ?").bind(original).run()
      replacement = await document('swap')
      await grantReference(replacement, 'grp-7', 'manager')
    }
    expect(await toolResult(await mcp(bearer, 'delete_artefact', { slug: 'swap' }))).toMatchObject({
      isError: true,
      value: { error: 'conflict' },
    })
    expect(await state(replacement)).toMatchObject({ slug: 'swap', deletedAt: null })
    expect(await changes(replacement)).toEqual([])
    expect(await outcomes()).toEqual([['mcp.delete_artefact', 'failed']])
  })

  it('refuses a title for the document read when its slug named nothing as the call arrived', async () => {
    const id = await document('back')
    await grantReference(id, 'grp-7', 'editor')
    application.answer = confirm({ groups: ['grp-7'] })
    const bearer = await token('user-back')
    const stored = () =>
      db
        .prepare('SELECT slug, title, updated_at AS updatedAt FROM artefacts WHERE id = ?')
        .bind(id)
        .first<{ slug: string; title: string; updatedAt: number }>()
    const read = await stored()
    const move = (slug: string) =>
      db.prepare('UPDATE artefacts SET slug = ? WHERE id = ?').bind(slug, id).run()
    await move('away')
    application.during = async () => {
      application.during = undefined
      await move('back')
    }
    const input = { slug: 'back', id, title: 'Late', expectedUpdatedAt: read?.updatedAt }
    expect(await toolResult(await mcp(bearer, 'set_artefact_title', input))).toMatchObject({
      isError: true,
      value: { error: 'conflict' },
    })
    expect(await stored()).toEqual(read)
    expect(await changes(id)).toEqual([])
    // Named from the start, the same call is accepted.
    expect(await toolResult(await mcp(bearer, 'set_artefact_title', input))).toMatchObject({ isError: false })
  })

  it('commits nothing for a session revoked during the lookup', async () => {
    const id = await document('revoked')
    await grantReference(id, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7'] })
    const session = await signedIn('dee', 'user-dee')
    application.during = () => db.prepare('UPDATE sessions SET revoked_at = 1').run()
    const response = await post(session, '/artefacts/revoked', { action: 'delete', artefactId: id })
    expect(response.status).toBe(404)
    expect(await state(id)).toMatchObject({ deletedAt: null })
    expect(await changes(id)).toEqual([])
    expect(await references()).toBe(0)
    expect(await outcomes()).toEqual([['manage.artefact_action', 'denied']])
  })

  it('shows a committed action without local authority when its notice cannot be stored', async () => {
    const id = await document('noted')
    await grantReference(id, 'grp-7', 'editor')
    application.answer = confirm({ groups: ['grp-7'] })
    const session = await signedIn('eve', 'user-eve')
    // The local row is an administrator with a pending request; the facts say otherwise.
    await db
      .prepare(
        "UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal' WHERE id = 'eve'",
      )
      .run()
    await db
      .prepare(
        "INSERT INTO members (id, kind, name, role, affiliation, status, created_at) VALUES ('waiting', 'human', 'Waiting', 'viewer', 'internal', 'pending', 1)",
      )
      .run()
    await db
      .prepare(
        "CREATE TRIGGER refuse_notice BEFORE INSERT ON ui_flashes BEGIN SELECT RAISE(ABORT, 'refused'); END",
      )
      .run()
    try {
      const response = await post(session, '/artefacts/noted', {
        action: 'tags',
        tags: 'kept',
        artefactId: id,
      })
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).not.toContain('forge-nav__pending')
      expect(html).not.toContain('/admin/members')
    } finally {
      await db.prepare('DROP TRIGGER refuse_notice').run()
    }
    expect(await state(id)).toMatchObject({ tags: 'kept' })
  })
})

describe('delegated document settings in Manage', () => {
  it('saves tags, renames and deletes from the detail page, one lookup per form', async () => {
    const id = await document('page-doc')
    await grantReference(id, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7'] })
    const session = await signedIn('ada', 'user-ada')

    const tagged = await post(session, '/artefacts/page-doc', {
      action: 'tags',
      tags: 'one, two',
      artefactId: id,
    })
    expect(tagged.status).toBe(303)
    expect(location(tagged).pathname).toBe('/artefacts/page-doc')
    // The notice belongs to the session, not to a local status: the next page, its own operation, shows it.
    const shown = await visit(session, `${location(tagged).pathname}${location(tagged).search}`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(await shown.text()).toContain('Tags updated.')
    const french = { ...runtime, config: { ...runtime.config, locale: 'fr' as const } }
    const renamed = await adminPages.request(
      new Request(new URL('/artefacts/page-doc', manage), {
        method: 'POST',
        headers: {
          ...navigation,
          ...session,
          'content-type': 'application/x-www-form-urlencoded',
          origin: manage,
        },
        body: new URLSearchParams({ action: 'rename', slug: 'page-new', artefactId: id }).toString(),
      }),
      undefined,
      french,
    )
    expect(location(renamed).pathname).toBe('/artefacts/page-new')
    const renamedNotice = await adminPages.request(
      new Request(new URL(`${location(renamed).pathname}${location(renamed).search}`, manage), {
        headers: { ...navigation, ...session, 'Sec-Fetch-Site': 'same-origin' },
      }),
      undefined,
      french,
    )
    expect(await renamedNotice.text()).toContain('Artefact renommé.')
    const deleted = await post(session, '/artefacts/page-new', { action: 'delete', artefactId: id })
    expect(location(deleted).pathname).toBe('/artefacts')

    expect(await state(id)).toMatchObject({ slug: 'page-new', tags: 'one,two' })
    expect((await state(id))?.deletedAt).not.toBeNull()
    expect(await outcomes()).toEqual([
      ['manage.artefact_action', 'allowed'],
      ['manage.artefact', 'allowed'],
      ['manage.artefact_action', 'allowed'],
      ['manage.artefact', 'allowed'],
      ['manage.artefact_action', 'allowed'],
    ])
  })

  it('refuses a stale form for a replaced document and a withdrawal on the same session', async () => {
    const original = await document('reused')
    await grantReference(original, 'grp-7', 'manager')
    application.answer = confirm({ groups: ['grp-7'] })
    const session = await signedIn('bea', 'user-bea')
    // The form was rendered for the original; the slug now names another document.
    await db.prepare(`UPDATE artefacts SET slug = 'retired' WHERE id = ?`).bind(original).run()
    const replacement = await document('reused')
    await grantReference(replacement, 'grp-7', 'manager')

    const stale = await post(session, '/artefacts/reused', { action: 'delete', artefactId: original })
    expect(stale.status).toBe(303)
    expect(await state(replacement)).toMatchObject({ deletedAt: null })
    expect(await state(original)).toMatchObject({ deletedAt: null })

    application.answer = confirm({ groups: [] })
    const withdrawn = await post(session, '/artefacts/reused', {
      action: 'tags',
      tags: 'late',
      artefactId: replacement,
    })
    expect(withdrawn.status).toBe(404)
    application.answer = () => 'fail'
    const unavailable = await post(session, '/artefacts/reused', {
      action: 'rename',
      slug: 'elsewhere',
      artefactId: replacement,
    })
    expect(unavailable.status).toBe(503)
    expect(unavailable.headers.get('Retry-After')).toBe('5')
    // A form of an action that delegated mode does not serve is refused before any lookup.
    const access = await post(session, '/artefacts/reused', {
      action: 'access',
      visibility: 'public',
      internalAccess: 'manager',
      artefactId: replacement,
    })
    expect(access.status).toBe(400)

    expect(await state(replacement)).toMatchObject({ slug: 'reused', visibility: 'private', tags: null })
    expect(await changes(replacement)).toEqual([])
    expect(await references()).toBe(0)
    expect(lookups()).toHaveLength(3)
    expect(await outcomes()).toEqual([
      ['manage.artefact_action', 'failed'],
      ['manage.artefact_action', 'denied'],
      ['manage.artefact_action', 'unavailable'],
    ])
  })

  it('saves and removes a favourite only on a readable document', async () => {
    const readable = await document('liked')
    await grantReference(readable, 'grp-7', 'reader')
    const hidden = await document('hidden')
    application.answer = confirm({ groups: ['grp-7'] })
    const session = await signedIn('cy', 'user-cy')

    expect((await post(session, '/artefacts', { save: readable })).status).toBe(303)
    expect((await post(session, '/artefacts', { save: hidden })).status).toBe(404)
    const saved = () =>
      db
        .prepare('SELECT artefact_id, member_id FROM artefact_favourites')
        .all<{ artefact_id: string; member_id: string }>()
    expect((await saved()).results).toEqual([
      { artefact_id: readable, member_id: expect.stringMatching(/^delegated:/) },
    ])
    expect(await references()).toBe(1)

    application.answer = () => 'fail'
    expect((await post(session, '/artefacts', { remove: readable })).status).toBe(503)
    application.answer = confirm({ groups: ['grp-7'] })
    expect((await post(session, '/artefacts', { remove: readable })).status).toBe(303)
    expect((await saved()).results).toEqual([])
    expect(await outcomes()).toEqual([
      ['manage.favourite', 'allowed'],
      ['manage.favourite', 'denied'],
      ['manage.favourite', 'unavailable'],
      ['manage.favourite', 'allowed'],
    ])
  })
})
