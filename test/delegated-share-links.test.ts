import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { type DelegatedProjection, projectDelegatedActor } from '../src/core/actor-projection'
import {
  createShareLink,
  getShareLink,
  revokeAllShareLinks,
  revokeShareLink,
  setVisibility,
} from '../src/core/artefacts'
import { hexChecksum } from '../src/core/blobs'
import { shareLinkStats } from '../src/core/share-link-stats'
import { read as readApp } from '../src/read'
import { artefact, bound, confirmation, db, delegated, grantReference } from './actor-projection-helpers'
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
import { documentPage, flashNavigation, location, manage, navigation, read, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const team = 'grp-7'
const manager = confirm({ groups: [team] })
const bytes = new TextEncoder().encode('<p>Synthetic</p>')
let hash = ''

beforeEach(async () => {
  hash = hexChecksum(await crypto.subtle.digest('SHA-256', bytes))
  await runtime.env.BLOBS.put(`blobs/${hash}`, bytes)
  application.answer = manager
})

async function document(slug = 'doc', visibility = 'private', access: 'manager' | 'editor' = 'manager') {
  const id = await artefact({ slug, visibility })
  await db.batch([
    db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
        VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
      .bind(id),
    db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?1, 1, 'index.html', ?2, ?3, 'text/html; charset=utf-8')`)
      .bind(id, hash, bytes.byteLength),
  ])
  await grantReference(id, team, access)
  return id
}

const call = async (bearer: string, name: string, args: object = {}) =>
  toolResult(await mcp(bearer, name, args))
const outcomes = async () => (await audits()).map(({ detail }) => [detail.operation, detail.outcome])
const post = (session: { cookie: string }, path: string, fields: Record<string, string>, target?: Runtime) =>
  visit(
    session,
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams(fields).toString(),
    },
    target,
  )
const target = (response: Response) => location(response).pathname + location(response).search
const open = (session: { cookie: string }, path: string, on?: Runtime) =>
  visit(session, path, { headers: flashNavigation }, on)

// Everything a share operation may write about the document, and whether the actor got a reference.
async function state(id: string) {
  const [links, entries, references] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        'SELECT id, revoked_at IS NOT NULL AS revoked FROM share_links WHERE artefact_id = ? ORDER BY rowid',
      )
      .bind(id),
    db.prepare('SELECT action, detail_json FROM audit_log WHERE artefact_id = ? ORDER BY rowid').bind(id),
    db.prepare("SELECT id FROM members WHERE kind = 'delegated'"),
  ])
  return { links: links.results, entries: entries.results, references: references.results }
}

async function seedLink(id: string, slug = 'doc') {
  const owner = await delegated('seed-manager', { groups: [team] })
  return createShareLink(runtime, owner, { slug, label: 'Seeded' }, id)
}

async function openShared(url: string) {
  const ctx = createExecutionContext()
  const response = await readApp(new Request(url, { headers: navigation }), new URL(url), runtime, ctx)
  await response.arrayBuffer()
  await waitOnExecutionContext(ctx)
  return response.status
}

// Runs `action` while the database refuses matching inserts into `table`.
async function refusingInsert(table: string, when: string, action: () => Promise<void>) {
  await db
    .prepare(
      `CREATE TRIGGER refuse_insert BEFORE INSERT ON ${table} WHEN ${when}
        BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    )
    .run()
  try {
    await action()
  } finally {
    await db.prepare('DROP TRIGGER refuse_insert').run()
  }
}

function duringLookup(change: () => Promise<unknown>) {
  application.during = async () => {
    application.during = undefined
    await change()
  }
}

describe('delegated share links over MCP', () => {
  it('runs the whole lifecycle, one lookup per call, without a key in any audit entry', async () => {
    const id = await document()
    const bearer = await token('user-1')
    const created = await call(bearer, 'create_share_link', { slug: 'doc', label: 'Press kit' })
    expect(created.isError).toBe(false)
    const { id: link, url } = created.value
    expect(url).toMatch(new RegExp(`^${read}/s/doc/[A-Za-z0-9_-]+/$`))
    const key = new URL(url).pathname.split('/')[3]

    // Delivery by key is anonymous: it counts the visit and asks the application nothing.
    expect(await openShared(url)).toBe(200)
    expect(lookups()).toHaveLength(1)

    const listed = await call(bearer, 'list_share_links', { slug: 'doc' })
    expect(listed.value.shareLinks).toMatchObject([{ id: link, label: 'Press kit', visits: 1 }])
    const detail = await call(bearer, 'get_artefact', { slug: 'doc' })
    expect(detail.value.shareLinks).toEqual(listed.value.shareLinks)
    const stats = await call(bearer, 'get_share_link_stats', { slug: 'doc', id: link })
    expect(stats.value).toMatchObject({ id: link, visits: 1, stats: { visits: 1 } })
    expect(stats.value).not.toHaveProperty('artefactId')
    for (const shown of [listed, detail, stats]) expect(JSON.stringify(shown.value)).not.toContain(key)
    expect((await call(bearer, 'get_share_link', { id: link })).value).toEqual({ url })
    expect(await call(bearer, 'revoke_share_link', { id: link })).toEqual({ isError: false, value: {} })
    expect(await openShared(url)).toBe(404)
    expect(await call(bearer, 'get_share_link', { id: link })).toMatchObject({
      value: { error: 'not_found' },
    })

    expect(await outcomes()).toEqual([
      ['mcp.create_share_link', 'allowed'],
      ['mcp.list_share_links', 'allowed'],
      ['mcp.get_artefact', 'allowed'],
      ['mcp.get_share_link_stats', 'allowed'],
      ['mcp.get_share_link', 'allowed'],
      ['mcp.revoke_share_link', 'allowed'],
      ['mcp.get_share_link', 'denied'],
    ])
    expect(lookups()).toHaveLength(7)
    // No read asks the directory about groups.
    expect(groupQueries()).toEqual([])
    const stored = await state(id)
    expect(stored.entries).toEqual([
      { action: 'share.create', detail_json: JSON.stringify({ id: link }) },
      { action: 'share.revoke', detail_json: JSON.stringify({ id: link }) },
    ])
    const { results } = await db.prepare('SELECT detail_json FROM audit_log').all()
    for (const secret of [key, 'Press kit', team]) expect(JSON.stringify(results)).not.toContain(secret)
  })

  it.each([
    ['an Editor', () => 'editor' as const, manager, 'forbidden'],
    ['an outsider', () => 'manager' as const, confirm({ groups: ['grp-other'] }), 'not_found'],
    [
      'an external member of the group',
      () => 'manager' as const,
      confirm({ groups: [team], affiliation: 'external' }),
      'not_found',
    ],
    ['an unconfirmed identity', () => 'manager' as const, () => 'fail' as const, 'unavailable'],
  ])('refuses %s everywhere and writes nothing', async (_who, access, answer, error) => {
    const id = await document()
    const link = await seedLink(id)
    if (access() === 'editor')
      await db.prepare("UPDATE artefact_grants SET access = 'editor' WHERE artefact_id = ?").bind(id).run()
    const before = await state(id)
    // The local row is an administrator that owns the document: no fallback uses it.
    const bearer = await token('user-2')
    await db.prepare("UPDATE members SET role = 'admin' WHERE kind = 'human'").run()
    application.answer = answer
    const calls: [string, object][] = [
      ['create_share_link', { slug: 'doc' }],
      ['list_share_links', { slug: 'doc' }],
      ['get_share_link_stats', { slug: 'doc', id: link.id }],
      ['get_share_link', { id: link.id }],
      ['revoke_share_link', { id: link.id }],
    ]
    for (const [name, args] of calls) {
      const refused = await call(bearer, name, args)
      // Without Manager access, a link ID gets one answer, so it never tells whether the link is active.
      const expected = error === 'forbidden' && 'id' in args ? 'not_found' : error
      expect([name, refused.isError, refused.value.error]).toEqual([name, true, expected])
      expect(JSON.stringify(refused.value)).not.toContain('/s/')
    }
    expect(await state(id)).toEqual(before)
    expect(lookups()).toHaveLength(calls.length)
    if (error === 'forbidden')
      for (const [name, args] of calls.slice(2)) {
        const active = await call(bearer, name, args)
        expect(await call(bearer, name, { ...args, id: crypto.randomUUID() })).toEqual(active)
      }
    expect(new Set((await outcomes()).map(([, outcome]) => outcome))).toEqual(
      new Set([error === 'unavailable' ? 'unavailable' : 'denied']),
    )
  })

  it('accepts a supplied key only from an administrator of the facts', async () => {
    const id = await document()
    const bearer = await token('user-3')
    const key = 'custom-key-0123456789'
    await db.prepare("UPDATE members SET role = 'admin' WHERE kind = 'human'").run()
    expect(await call(bearer, 'create_share_link', { slug: 'doc', key })).toMatchObject({
      value: { error: 'forbidden' },
    })
    expect(await state(id)).toEqual({ links: [], entries: [], references: [] })
    application.answer = confirm({ administration: { global: true, scopes: [] } })
    const created = await call(bearer, 'create_share_link', { slug: 'doc', key })
    expect(created.value.url).toBe(`${read}/s/doc/${key}/`)
    // A key already in use is refused whole.
    const before = await state(id)
    expect(await call(bearer, 'create_share_link', { slug: 'doc', key })).toMatchObject({
      value: { error: 'conflict' },
    })
    expect(await state(id)).toEqual(before)
  })

  it('returns a committed creation when only its lookup entry cannot be stored', async () => {
    const id = await document()
    const bearer = await token('user-audit')
    await refusingInsert('audit_log', "NEW.action = 'authority.lookup'", async () => {
      const created = await call(bearer, 'create_share_link', { slug: 'doc' })
      expect(created.isError).toBe(false)
      expect(created.value.url).toContain('/s/doc/')
    })
    expect((await state(id)).links).toHaveLength(1)
  })

  it('refuses a slug that another document took during the lookup', async () => {
    const original = await document()
    const bearer = await token('user-4')
    let taken = original
    for (const name of ['create_share_link', 'list_share_links']) {
      let link = ''
      duringLookup(async () => {
        await db.prepare("UPDATE artefacts SET slug = 'gone-' || id WHERE id = ?").bind(taken).run()
        taken = await document()
        link = (await seedLink(taken)).id
      })
      expect(await call(bearer, name, { slug: 'doc' })).toMatchObject({ value: { error: 'conflict' } })
      expect((await state(taken)).links).toEqual([{ id: link, revoked: 0 }])
    }
    // Statistics pin the document too, even for a link of the replacement.
    const { id } = await seedLink(taken)
    const moved = await call(bearer, 'get_share_link_stats', { slug: 'doc', id })
    expect(moved.isError).toBe(false)
    const actor = await delegated('user-5', { groups: [team] })
    await expect(shareLinkStats(runtime, actor, { slug: 'doc', id }, original)).rejects.toMatchObject({
      code: 'conflict',
    })
  })

  it('reveals and writes nothing once the link or the credential is revoked during the lookup', async () => {
    const id = await document()
    const { id: link } = await seedLink(id)
    const bearer = await token('user-6')
    duringLookup(() => db.prepare('UPDATE api_tokens SET revoked_at = 1').run())
    const before = await state(id)
    const created = await call(bearer, 'create_share_link', { slug: 'doc' })
    expect(created).toMatchObject({ isError: true, value: { error: 'forbidden' } })
    expect(await state(id)).toEqual(before)

    const other = await token('user-7')
    duringLookup(() => db.prepare('UPDATE api_tokens SET revoked_at = 1').run())
    expect(await call(other, 'get_share_link', { id: link })).toMatchObject({ value: { error: 'forbidden' } })

    const last = await token('user-8')
    duringLookup(() => db.prepare('UPDATE share_links SET revoked_at = 1').run())
    expect(await call(last, 'get_share_link', { id: link })).toMatchObject({ value: { error: 'not_found' } })
    expect(await call(last, 'revoke_share_link', { id: link })).toMatchObject({
      value: { error: 'not_found' },
    })
  })
})

describe('changes between the decision and the commit', () => {
  // Runs `change` right before the operation's write batch reaches the database.
  function racing(change: () => Promise<unknown>): Runtime {
    let raced = false
    const DB = new Proxy(db, {
      get(inner, property) {
        if (property !== 'batch') {
          const value = Reflect.get(inner, property)
          return typeof value === 'function' ? value.bind(inner) : value
        }
        return async (statements: D1PreparedStatement[]) => {
          if (!raced) {
            raced = true
            await change()
          }
          return inner.batch(statements)
        }
      },
    })
    return { ...runtime, env: { ...runtime.env, DB } }
  }
  type Write = (on: Runtime, actor: DelegatedProjection, id: string, link: string) => Promise<unknown>
  const writes: [string, Write][] = [
    ['create', (on, actor, id) => createShareLink(on, actor, { slug: 'doc' }, id)],
    ['revoke', (on, actor, id, link) => revokeShareLink(on, actor, link, 'doc', id)],
    ['revoke all', (on, actor, id) => revokeAllShareLinks(on, actor, 'doc', id, 2)],
  ]
  const changes: [string, string, string][] = [
    ['the grant is removed', 'DELETE FROM artefact_grants WHERE artefact_id = ?', 'not_found'],
    ['the slug moves', "UPDATE artefacts SET slug = 'moved' WHERE id = ?", 'not_found'],
    ['the document is deleted', 'UPDATE artefacts SET deleted_at = 1 WHERE id = ?', 'not_found'],
  ]
  const cases = writes.flatMap(([name, write]) =>
    changes.map(([change, sql, code]) => ({ name, write, change, sql, code })),
  )
  it.each(cases)('$name writes nothing when $change', async ({ write, sql, code }) => {
    const id = await document()
    const { id: link } = await seedLink(id)
    await seedLink(id)
    const before = await state(id)
    // Projected without its reference: a refused write must not create it either.
    const identity = bound('racer')
    const actor = await projectDelegatedActor(db, identity, confirmation(identity, { groups: [team] }))
    if (!actor) throw new Error('Expected a projected actor')
    const on = racing(() => db.prepare(sql).bind(id).run())
    await expect(write(on, actor, id, link)).rejects.toMatchObject({ code })
    expect(await state(id)).toEqual(before)
  })

  it('revokes no link when their number changes after the confirmation was checked', async () => {
    const id = await document()
    await seedLink(id)
    const actor = await delegated('racer', { groups: [team] })
    const on = racing(() => seedLink(id))
    await expect(revokeAllShareLinks(on, actor, 'doc', id, 1)).rejects.toMatchObject({
      code: 'conflict',
      activeLinks: 2,
    })
    expect((await state(id)).links.map(({ revoked }) => revoked)).toEqual([0, 0])
    expect(await revokeAllShareLinks(runtime, actor, 'doc', id, 2)).toEqual({ revoked: 2 })
    expect(await revokeAllShareLinks(runtime, actor, 'doc', id, 0)).toEqual({ revoked: 0 })
    expect((await state(id)).entries.filter(({ action }) => action === 'share.revoke_all')).toHaveLength(1)
  })

  it('keeps an existing link readable by its Managers after a rename and a visibility change', async () => {
    const id = await document()
    const { id: link, url } = await seedLink(id)
    const actor = await delegated('user-9', { groups: [team] })
    await setVisibility(runtime, actor, 'doc', 'public', id)
    await db.prepare("UPDATE artefacts SET slug = 'renamed' WHERE id = ?").bind(id).run()
    expect(await getShareLink(runtime, actor, link)).toEqual({ url: url.replace('/doc/', '/renamed/') })
    // A public document gives readers no share right.
    const reader = await delegated('user-10')
    await expect(getShareLink(runtime, reader, link)).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('delegated share links in Manage', () => {
  const detail = '/artefacts/doc'
  const create = (session: { cookie: string }, id: string, on?: Runtime) =>
    post(session, detail, { action: 'create-share', artefactId: id, label: 'Press kit' }, on)
  const secret = /<code>(https:\/\/read\.forge\.example\/s\/doc\/[^<]+)<\/code>/

  it.each(['en', 'fr'] as const)('creates, copies, measures and revokes a link in %s', async (locale) => {
    const id = await document()
    const session = await signedIn('ana', 'user-ana')
    const on = { ...runtime, config: { ...runtime.config, locale } }
    const text = (en: string, fr: string) => (locale === 'fr' ? fr : en)
    const created = await create(session, id, on)
    expect(created.status).toBe(303)
    expect(await created.text()).not.toContain('/s/')
    const notice = await (await open(session, target(created), on)).text()
    const url = secret.exec(notice)?.[1]
    expect(url).toBeDefined()
    // One delivery: the same address shows the page without the URL.
    const again = await (await open(session, target(created), on)).text()
    expect(again).not.toContain('/s/doc/')
    expect(again).toContain(text('1 active share link', '1 lien de partage actif'))
    expect(again).toContain('Press kit')
    expect(again).not.toContain('name="key"')

    const [{ id: link }] = (await state(id)).links
    const copy = await post(session, `${detail}/share-links/${link}/copy`, { artefactId: id }, on)
    expect(await copy.json()).toEqual({ url })
    expect(await openShared(url as string)).toBe(200)
    const lookupsBefore = lookups().length
    const groupsBefore = groupQueries().length
    const stats = await open(session, `${detail}/share-links/${link}?days=7`, on)
    expect(stats.status).toBe(200)
    const statistics = await stats.text()
    expect(statistics).toContain(text('First visit', 'Première visite'))
    expect(statistics).not.toContain((url as string).split('/')[5])
    expect(lookups()).toHaveLength(lookupsBefore + 1)
    expect(groupQueries()).toHaveLength(groupsBefore)

    const revoked = await post(
      session,
      detail,
      { action: 'revoke-share', artefactId: id, id: String(link) },
      on,
    )
    expect(await (await open(session, target(revoked), on)).text()).toContain(
      text('Share link disabled.', 'Lien de partage désactivé.'),
    )
    expect((await open(session, `${detail}/share-links/${link}`, on)).status).toBe(404)
    expect(await outcomes()).toEqual([
      ['manage.artefact_action', 'allowed'],
      ['manage.room', 'allowed'],
      ['manage.room', 'allowed'],
      ['manage.copy_share_link', 'allowed'],
      ['manage.share_link_stats', 'allowed'],
      ['manage.artefact_action', 'allowed'],
      ['manage.room', 'allowed'],
      ['manage.share_link_stats', 'denied'],
    ])
  })

  it('delivers a new URL only to its session, while that identity still manages the document', async () => {
    const id = await document()
    const session = await signedIn('bea', 'user-bea')
    const other = await signedIn('cal', 'user-cal')
    const created = target(await create(session, id))
    // Another session, an unavailable lookup, and lost Manager access show nothing and take nothing.
    expect(await (await open(other, created)).text()).not.toContain('/s/doc/')
    application.answer = () => 'fail'
    expect((await open(session, created)).status).toBe(503)
    await db.prepare("UPDATE artefact_grants SET access = 'reader' WHERE artefact_id = ?").bind(id).run()
    application.answer = manager
    const reader = await (await open(session, created)).text()
    expect(reader).not.toContain('/s/doc/')
    expect(reader).not.toContain('Press kit')
    expect(reader).not.toContain('share-links')
    await db.prepare("UPDATE artefact_grants SET access = 'manager' WHERE artefact_id = ?").bind(id).run()
    expect(await (await open(session, created)).text()).toMatch(secret)
    expect(await (await open(session, created)).text()).not.toMatch(secret)

    // The same session under another instance is another identity: it neither sees nor uses the notice.
    const second = target(await create(session, id))
    const authority = {
      ...runtime.config.authority,
      instance: 'forge-other',
    } as Runtime['config']['authority']
    await grantReference(id, team, 'manager', 'internal', 'forge-other')
    const elsewhere = await open(session, second, { ...runtime, config: { ...runtime.config, authority } })
    expect(elsewhere.status).toBe(200)
    expect(await elsewhere.text()).not.toContain('Share link created')
    const { results } = await db.prepare('SELECT * FROM ui_flashes').all()
    expect(JSON.stringify(results)).not.toContain('/s/doc/')
    expect(await (await open(session, second)).text()).toMatch(secret)
  })

  it('shows no URL for a link revoked before its notice', async () => {
    const id = await document()
    const session = await signedIn('fay', 'user-fay')
    const created = target(await create(session, id))
    await db.prepare('UPDATE share_links SET revoked_at = 1').run()
    const html = await (await open(session, created)).text()
    expect(html).not.toContain('/s/doc/')
    expect(html).not.toContain('Share link created')
  })

  it('reads the URL in the statement that takes the notice, never after it', async () => {
    const id = await document()
    const session = await signedIn('jan', 'user-jan')
    const created = target(await create(session, id))
    // Ends the session and the link as soon as the notice is taken: a second read would see both.
    await db
      .prepare(
        `CREATE TRIGGER notice_taken AFTER DELETE ON ui_flashes BEGIN
          UPDATE sessions SET revoked_at = 1; UPDATE share_links SET revoked_at = 1; END`,
      )
      .run()
    try {
      const page = await open(session, created)
      expect(page.status).toBe(200)
      expect(await page.text()).toMatch(secret)
    } finally {
      await db.prepare('DROP TRIGGER notice_taken').run()
    }
    expect((await open(session, created)).status).not.toBe(200)
  })

  it('takes no notice for a session revoked before the page claims it', async () => {
    const id = await document()
    const session = await signedIn('kim', 'user-kim')
    const created = target(await create(session, id))
    duringLookup(() => db.prepare('UPDATE sessions SET revoked_at = 1').run())
    const page = await open(session, created)
    expect(page.status).toBe(404)
    expect(await page.text()).not.toContain('/s/doc/')
    expect(await db.prepare('SELECT COUNT(*) AS n FROM ui_flashes').first('n')).toBe(1)
  })

  it('shows no share metadata once the session is revoked during a page lookup', async () => {
    const id = await document()
    const { id: link } = await seedLink(id)
    for (const [name, path] of [
      ['gia', documentPage('doc')],
      ['hal', `${detail}/share-links/${link}`],
    ]) {
      const session = await signedIn(name, `user-${name}`)
      duringLookup(() => db.prepare('UPDATE sessions SET revoked_at = 1').run())
      const page = await open(session, path)
      expect(page.status).toBe(404)
      expect(await page.text()).not.toContain('Seeded')
    }
  })

  it('keeps the number of links from a Manager who became a Reader before the notice', async () => {
    const id = await document()
    const session = await signedIn('ivo', 'user-ivo')
    await seedLink(id)
    await seedLink(id)
    const stale = await post(session, detail, { action: 'revoke-all', artefactId: id, confirmedCount: '1' })
    await db.prepare("UPDATE artefact_grants SET access = 'reader' WHERE artefact_id = ?").bind(id).run()
    const html = await (await open(session, target(stale))).text()
    expect(html).toContain('conflicts with the current state')
    expect(html).not.toMatch(/active share links?|Active share links/)
  })

  it.each([
    ['notice', 'ui_flashes', '1', 200],
    ['lookup entry', 'audit_log', "NEW.action = 'authority.lookup'", 303],
  ])('reports a committed creation whose %s cannot be stored', async (_what, table, when, status) => {
    const id = await document()
    const session = await signedIn('dov', 'user-dov')
    await refusingInsert(table, when, async () => {
      const response = await create(session, id)
      expect(response.status).toBe(status)
      expect(await response.text()).not.toContain('/s/doc/')
    })
    expect((await state(id)).links).toHaveLength(1)
  })

  it('refuses stale counts, a replaced document, a revoked session and malformed requests', async () => {
    const id = await document()
    const session = await signedIn('eli', 'user-eli')
    const { id: link } = await seedLink(id)
    const confirmed = { action: 'revoke-all', artefactId: id, confirmedCount: '1' }
    await seedLink(id)
    const stale = await post(session, detail, confirmed)
    expect(await (await open(session, target(stale))).text()).toContain('2 active share links')
    expect((await state(id)).links.every(({ revoked }) => revoked === 0)).toBe(true)

    const count = lookups().length
    for (const bad of [
      await post(session, detail, { ...confirmed, confirmedCount: 'all' }),
      await post(session, `${detail}/share-links/${link}/copy`, { artefactId: 'nope' }),
      await visit(session, `${detail}/share-links/${link}?days=8`),
    ])
      expect(bad.status).toBe(400)
    expect(lookups()).toHaveLength(count)

    await db.prepare("UPDATE artefacts SET slug = 'gone' WHERE id = ?").bind(id).run()
    const replacement = await document()
    await seedLink(replacement)
    const before = await state(replacement)
    await post(session, detail, confirmed)
    await create(session, id)
    await post(session, detail, { action: 'revoke-share', artefactId: id, id: link })
    const copy = await post(session, `${detail}/share-links/${link}/copy`, { artefactId: id })
    expect(copy.status).toBe(404)
    expect(await copy.text()).not.toContain('/s/')
    expect(await state(replacement)).toEqual(before)

    // Manage tells an outage from that refusal by this status.
    const answer = application.answer
    application.answer = () => 'fail'
    const outage = await post(session, `/artefacts/gone/share-links/${link}/copy`, { artefactId: id })
    expect(outage.status).toBe(503)
    expect(await outage.text()).not.toContain('/s/')
    application.answer = answer
    duringLookup(() => db.prepare('UPDATE sessions SET revoked_at = 1').run())
    const ended = await post(session, '/artefacts/gone/share-links/'.concat(link, '/copy'), {
      artefactId: id,
    })
    expect(ended.status).toBe(404)
    expect(await ended.text()).not.toContain('/s/')
  })
})
