import { beforeEach, describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { type DelegatedProjection, projectDelegatedActor } from '../src/core/actor-projection'
import { createShareLink, setRedirects } from '../src/core/artefacts'
import { createShortLink, deleteShortLink, updateShortLink } from '../src/core/short-links'
import { resolveShortLink } from '../src/core/short-redirect'
import { mcpInstructions } from '../src/manage/mcp/instructions'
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
  shortOrigin,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { flashNavigation, formValue, location, manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const team = 'grp-7'
const manager = confirm({ groups: [team] })
const administrator = confirm({ administration: { global: true, scopes: [] } })
const external = 'https://example.com/landing'

beforeEach(() => {
  application.answer = manager
})

async function document(slug = 'doc') {
  const id = await artefact({ slug })
  await grantReference(id, team, 'manager')
  return id
}

// A share link of the document and its URL, made by another Manager.
async function shared(id: string, slug = 'doc') {
  const owner = await delegated('seed-manager', { groups: [team] })
  return createShareLink(runtime, owner, { slug }, id)
}

async function seedShort(code: string, target: string) {
  const owner = await delegated('seed-manager', { groups: [team] })
  return createShortLink(runtime, owner, { code, target })
}

const call = async (bearer: string, name: string, args: object = {}) =>
  toolResult(await mcp(bearer, name, args))
const outcomes = async () => (await audits()).map(({ detail }) => [detail.operation, detail.outcome])

// Everything these operations write, and whether the actor got an attribution reference.
async function state() {
  const results = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT id, code, target_url, share_link_id, updated_by FROM short_links ORDER BY rowid'),
    db.prepare('SELECT from_prefix, target_artefact_id, target_path FROM redirects ORDER BY from_prefix'),
    db.prepare(
      "SELECT action, detail_json FROM audit_log WHERE action LIKE 'short.%' OR action LIKE 'redirects.%' ORDER BY rowid",
    ),
    db.prepare("SELECT id FROM members WHERE kind = 'delegated' ORDER BY id"),
  ])
  const [links, redirects, entries, references] = results.map((result) => result.results)
  return { links, redirects, entries, references }
}

function duringLookup(change: () => Promise<unknown>) {
  application.during = async () => {
    application.during = undefined
    await change()
  }
}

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

// Projected without its reference: a refused write must not create it either.
async function newcomer(facts: Parameters<typeof confirmation>[1]) {
  const identity = bound('racer')
  const actor = await projectDelegatedActor(db, identity, confirmation(identity, facts))
  if (!actor) throw new Error('Expected a projected actor')
  return actor
}

describe('delegated short links over MCP', () => {
  it('runs the whole lifecycle with one lookup per call and no key or fact in the entries', async () => {
    const id = await document()
    const share = await shared(id)
    const key = new URL(share.url).pathname.split('/')[3]
    const bearer = await token('user-1')

    const created = await call(bearer, 'create_short_link', { target: external, code: 'Promo' })
    expect(created).toMatchObject({
      isError: false,
      value: { code: 'Promo', url: `${shortOrigin}/Promo`, target: { type: 'url', url: external } },
    })
    // The public redirect stays anonymous.
    expect(await resolveShortLink(runtime, 'Promo')).toMatchObject({ kind: 'redirect', location: external })
    expect(lookups()).toHaveLength(1)

    const moved = await call(bearer, 'update_short_link', { code: 'Promo', target: share.url })
    const target = { type: 'share', shareLinkId: share.id, slug: 'doc', active: true }
    expect(moved.value).toMatchObject({ code: 'Promo', target })
    expect(await resolveShortLink(runtime, 'Promo')).toMatchObject({ location: share.url })
    const [{ id: link }] = (await state()).links
    await db
      .prepare(
        `INSERT INTO short_link_visits (short_link_id, at, bot, browser) VALUES (?1, ?2, 0, 'other'),
          (?1, ?2, 1, 'other')`,
      )
      .bind(link, Date.now())
      .run()
    expect((await call(bearer, 'list_short_links')).value.shortLinks).toMatchObject([
      { code: 'Promo', target },
    ])
    expect((await call(bearer, 'get_short_link_stats', { code: 'Promo' })).value).toMatchObject({
      stats: { visits: 2, nonBotVisits: 1 },
    })
    for (const args of [{}, { code: 'Promo' }])
      expect((await call(bearer, 'list_short_link_visits', args)).value.visits).toHaveLength(2)
    expect(await call(bearer, 'delete_short_link', { code: 'Promo' })).toEqual({ isError: false, value: {} })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM short_link_visits').first('n')).toBe(0)

    expect(await outcomes()).toEqual([
      ['mcp.create_short_link', 'allowed'],
      ['mcp.update_short_link', 'allowed'],
      ['mcp.list_short_links', 'allowed'],
      ['mcp.get_short_link_stats', 'allowed'],
      ['mcp.list_short_link_visits', 'allowed'],
      ['mcp.list_short_link_visits', 'allowed'],
      ['mcp.delete_short_link', 'allowed'],
    ])
    expect(lookups()).toHaveLength(7)
    expect(groupQueries()).toEqual([])
    const { entries } = await state()
    expect(entries.map(({ action, detail_json }) => [action, JSON.parse(String(detail_json))])).toEqual([
      ['short.create', { code: 'Promo', url: external }],
      ['short.update', { code: 'Promo', shareLinkId: share.id }],
      ['short.delete', { code: 'Promo', shareLinkId: share.id }],
    ])
    expect(JSON.stringify(entries)).not.toContain(key)
    for (const { detail_json } of await audits())
      for (const hidden of ['Promo', external, key, team, share.id]) expect(detail_json).not.toContain(hidden)
  })

  it.each([
    ['an outsider', confirm(), 'not_found', 'forbidden'],
    [
      'an external member of the group',
      confirm({ groups: [team], affiliation: 'external' }),
      'forbidden',
      'forbidden',
    ],
    ['an unconfirmed identity', () => 'fail' as const, 'unavailable', 'unavailable'],
  ])('refuses %s a link to a share and writes nothing', async (_who, answer, hidden, target) => {
    const share = await shared(await document())
    await seedShort('deck', share.url)
    await seedShort('open', external)
    const bearer = await token('user-2')
    // The local row is an administrator: no fallback uses it.
    await db.prepare("UPDATE members SET role = 'admin' WHERE kind = 'human'").run()
    const before = await state()
    application.answer = answer
    const calls: [string, object, string][] = [
      ['create_short_link', { target: share.url }, target],
      ['update_short_link', { code: 'deck', target: external }, hidden],
      ['update_short_link', { code: 'open', target: share.url }, target],
      ['delete_short_link', { code: 'deck' }, hidden],
      ['get_short_link_stats', { code: 'deck' }, hidden],
      ['list_short_link_visits', { code: 'deck' }, hidden],
    ]
    for (const [name, args, error] of calls) {
      const refused = await call(bearer, name, args)
      expect([name, refused.isError, refused.value.error]).toEqual([name, true, error])
    }
    expect(await state()).toEqual(before)
    const listed = await call(bearer, 'list_short_links')
    if (hidden === 'not_found') {
      expect(listed.value.shortLinks.map(({ code }: { code: string }) => code)).toEqual(['open'])
      // A hidden code answers exactly as a free one.
      expect(await call(bearer, 'get_short_link_stats', { code: 'deck' })).toEqual(
        await call(bearer, 'get_short_link_stats', { code: 'free' }),
      )
    } else expect(listed.value.error).toBe(hidden)
    expect(lookups()).toHaveLength(calls.length + 1 + (hidden === 'not_found' ? 2 : 0))
    expect(new Set((await outcomes()).slice(0, calls.length).map(([, outcome]) => outcome))).toEqual(
      new Set([hidden === 'unavailable' ? 'unavailable' : 'denied']),
    )
  })

  it('refuses a code reused, a destination replaced or a share revoked during the lookup', async () => {
    const id = await document()
    const share = await shared(id)
    const bearer = await token('user-3')
    const codeCalls: [string, object][] = [
      ['update_short_link', { code: 'Promo', target: 'https://example.org/' }],
      ['delete_short_link', { code: 'Promo' }],
      ['get_short_link_stats', { code: 'Promo' }],
      ['list_short_link_visits', { code: 'Promo' }],
    ]
    await seedShort('Promo', external)
    for (const [name, args] of codeCalls) {
      let replaced: Awaited<ReturnType<typeof state>> | undefined
      duringLookup(async () => {
        await db.prepare('DELETE FROM short_links').run()
        await seedShort('Promo', external)
        replaced = await state()
      })
      expect(await call(bearer, name, args)).toMatchObject({ value: { error: 'not_found' } })
      expect(await state()).toEqual(replaced)
    }
    for (const [name, args] of codeCalls.slice(0, 2)) {
      await db.prepare('UPDATE short_links SET target_url = ?').bind(external).run()
      duringLookup(() => db.prepare("UPDATE short_links SET target_url = 'https://example.net/'").run())
      expect(await call(bearer, name, args)).toMatchObject({ value: { error: 'conflict' } })
      expect((await state()).links).toMatchObject([{ target_url: 'https://example.net/' }])
    }
    const before = await state()
    duringLookup(() => db.prepare('UPDATE share_links SET revoked_at = 1').run())
    expect(await call(bearer, 'create_short_link', { target: share.url })).toMatchObject({
      value: { error: 'not_found' },
    })
    expect(await state()).toEqual(before)
  })

  it('refuses a credential revoked during the lookup, and a withdrawal at the next call', async () => {
    const share = await shared(await document())
    await seedShort('deck', share.url)
    const before = await state()
    const calls: [string, object][] = [
      ['create_short_link', { target: external }],
      ['delete_short_link', { code: 'deck' }],
      ['list_short_links', {}],
      ['set_redirects', { add: [], remove: ['/a/old/'] }],
      ['list_groups', {}],
    ]
    for (const [index, [name, args]] of calls.entries()) {
      const bearer = await token(`user-revoked-${index}`)
      duringLookup(() => db.prepare('UPDATE api_tokens SET revoked_at = 1').run())
      expect(await call(bearer, name, args)).toMatchObject({ value: { error: 'forbidden' } })
    }
    expect(groupQueries()).toEqual([])
    expect(await state()).toEqual(before)

    const bearer = await token('user-withdrawn')
    expect((await call(bearer, 'list_short_links')).value.shortLinks).toHaveLength(1)
    application.answer = confirm()
    expect((await call(bearer, 'list_short_links')).value.shortLinks).toEqual([])
    expect(await call(bearer, 'delete_short_link', { code: 'deck' })).toMatchObject({
      value: { error: 'not_found' },
    })
  })

  it('keeps both rules in instructions that clients do not cut', () => {
    const instructions = mcpInstructions(true, true)
    expect(instructions).toContain('Short links are public')
    expect(instructions).toContain('hiddenGroups')
    expect(instructions.length).toBeLessThanOrEqual(4000)
  })
})

describe('short-link changes between the decision and the commit', () => {
  type Write = (on: Runtime, actor: DelegatedProjection, share: string) => Promise<unknown>
  const create: Write = (on, actor, target) => createShortLink(on, actor, { code: 'new', target })
  const retarget: Write = (on, actor, target) => updateShortLink(on, actor, { code: 'open', target })
  const release: Write = (on, actor) => updateShortLink(on, actor, { code: 'deck', target: external })
  const remove: Write = (on, actor) => deleteShortLink(on, actor, 'deck')
  const cases: [string, Write, string, string][] = [
    ['create, new share revoked', create, 'UPDATE share_links SET revoked_at = 1', 'not_found'],
    ['create, share address replaced', create, "UPDATE artefacts SET slug = 'moved'", 'not_found'],
    ['retarget, share address replaced', retarget, "UPDATE artefacts SET slug = 'moved'", 'not_found'],
    ['create, target access removed', create, 'DELETE FROM artefact_grants', 'forbidden'],
    ['create, target deleted', create, 'UPDATE artefacts SET deleted_at = 1', 'not_found'],
    ['create, code taken', create, "UPDATE short_links SET code = 'new' WHERE code = 'open'", 'conflict'],
    ['retarget, new share revoked', retarget, 'UPDATE share_links SET revoked_at = 1', 'not_found'],
    ['retarget, target access removed', retarget, 'DELETE FROM artefact_grants', 'forbidden'],
    [
      'retarget, destination replaced',
      retarget,
      "UPDATE short_links SET target_url = 'https://x.example/' WHERE code = 'open'",
      'conflict',
    ],
    ['release, current access removed', release, 'DELETE FROM artefact_grants', 'not_found'],
    [
      'release, link replaced',
      release,
      "UPDATE short_links SET id = 'other' WHERE code = 'deck'",
      'not_found',
    ],
    ['delete, current access removed', remove, 'DELETE FROM artefact_grants', 'not_found'],
    ['delete, link replaced', remove, "UPDATE short_links SET id = 'other' WHERE code = 'deck'", 'not_found'],
    ['delete, destination purged', remove, 'DELETE FROM share_links', 'conflict'],
  ]
  it.each(cases)('%s: writes nothing', async (_name, write, change, code) => {
    const share = await shared(await document())
    await seedShort('deck', share.url)
    await seedShort('open', external)
    const actor = await newcomer({ groups: [team] })
    let changed: Awaited<ReturnType<typeof state>> | undefined
    const on = racing(async () => {
      await db.prepare(change).run()
      changed = await state()
    })
    await expect(write(on, actor, share.url)).rejects.toMatchObject({ code })
    expect(await state()).toEqual(changed)
  })
})

describe('delegated redirects over MCP', () => {
  it('follows the administration fact, not the local role or a scope', async () => {
    const id = await document()
    const bearer = await token('user-1')
    await db.prepare("UPDATE members SET role = 'admin' WHERE kind = 'human'").run()
    const args = { add: [{ fromPrefix: '/a/old/', toPrefix: '/a/doc/' }], remove: [] }
    const before = await state()
    for (const [answer, error] of [
      [confirm({ administration: { global: false, scopes: ['editorial'] } }), 'forbidden'],
      [manager, 'forbidden'],
      [() => 'fail' as const, 'unavailable'],
    ] as const) {
      application.answer = answer
      expect(await call(bearer, 'set_redirects', args)).toMatchObject({ value: { error } })
    }
    expect(await state()).toEqual(before)

    await db.prepare("UPDATE members SET role = 'publisher' WHERE kind = 'human'").run()
    application.answer = administrator
    expect(await call(bearer, 'set_redirects', args)).toEqual({ isError: false, value: {} })
    const share = [{ fromPrefix: '/s/old/', toPrefix: '/s/doc/' }]
    expect(await call(bearer, 'set_redirects', { add: share, remove: ['/a/old/'] })).toMatchObject({
      isError: false,
    })
    // A prefix never crosses from public to share addresses, and never names a key.
    for (const [fromPrefix, toPrefix] of [
      ['/a/old/', '/s/doc/'],
      ['/s/old/', '/a/doc/'],
      ['/s/old/key/', '/s/doc/'],
    ])
      expect(
        await call(bearer, 'set_redirects', { add: [{ fromPrefix, toPrefix }], remove: [] }),
      ).toMatchObject({ value: { error: 'invalid_input' } })
    expect((await state()).redirects).toEqual([
      { from_prefix: '/s/old/', target_artefact_id: id, target_path: '' },
    ])
    expect((await outcomes()).map(([, outcome]) => outcome)).toEqual([
      'denied',
      'denied',
      'unavailable',
      'allowed',
      'allowed',
      'failed',
      'failed',
      'failed',
    ])
    expect(lookups()).toHaveLength(8)
    expect(groupQueries()).toEqual([])
  })

  it('refuses a target slug or a redirect replaced during the lookup, whole', async () => {
    const id = await document()
    const bearer = await token('user-2')
    application.answer = administrator
    const add = [{ fromPrefix: '/a/old/', toPrefix: '/a/doc/' }]
    const before = await state()
    duringLookup(async () => {
      await db.prepare("UPDATE artefacts SET slug = 'moved' WHERE id = ?").bind(id).run()
      await document()
    })
    expect(await call(bearer, 'set_redirects', { add, remove: [] })).toMatchObject({
      value: { error: 'conflict' },
    })
    expect(await state()).toEqual(before)

    expect((await call(bearer, 'set_redirects', { add, remove: [] })).isError).toBe(false)
    duringLookup(() => db.prepare('UPDATE redirects SET target_artefact_id = ?').bind(id).run())
    const fresh = [{ fromPrefix: '/a/other/', toPrefix: '/a/doc/' }]
    expect(await call(bearer, 'set_redirects', { add: fresh, remove: ['/a/old/'] })).toMatchObject({
      value: { error: 'conflict' },
    })
    // An addition overwrites the redirect it found on arrival, not one replaced or created since.
    for (const fromPrefix of ['/a/old/', '/a/other/']) {
      duringLookup(() =>
        db
          .prepare(`INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
            VALUES (?, 'old', ?, 'new/', 1, 'founder') ON CONFLICT(from_prefix) DO UPDATE SET target_path = 'new/'`)
          .bind(fromPrefix, id)
          .run(),
      )
      const again = [{ fromPrefix, toPrefix: '/a/doc/' }]
      expect(await call(bearer, 'set_redirects', { add: again, remove: [] })).toMatchObject({
        value: { error: 'conflict' },
      })
    }
    expect((await state()).redirects.map(({ target_path }) => target_path)).toEqual(['new/', 'new/'])
    await db.prepare("DELETE FROM redirects WHERE from_prefix = '/a/other/'").run()
    // The batch also refuses a target deleted since the lookup.
    const actor = await newcomer({ administration: { global: true, scopes: [] } })
    const current = await state()
    const on = racing(() => db.prepare('UPDATE artefacts SET deleted_at = 1').run())
    await expect(setRedirects(on, actor, { add: fresh, remove: ['/a/old/'] })).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(await state()).toEqual(current)
  })
})

describe('delegated short links and redirects in Manage', () => {
  type Session = { cookie: string }
  const post = (session: Session, path: string, fields: Record<string, string>, on = runtime) =>
    visit(
      session,
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
        body: new URLSearchParams(fields).toString(),
      },
      on,
    )
  const open = (session: Session, path: string, on = runtime) =>
    visit(session, path, { headers: flashNavigation }, on)
  const follow = async (session: Session, response: Response, on = runtime) => {
    expect(response.status).toBe(303)
    const { pathname, search } = location(response)
    return (await open(session, pathname + search, on)).text()
  }
  const redirects = '/admin/redirects'

  it.each(['en', 'fr'] as const)('manages a short link in %s', async (locale) => {
    const share = await shared(await document())
    const session = await signedIn('ana', 'user-ana')
    const on = { ...runtime, config: { ...runtime.config, locale } }
    const text = (en: string, fr: string) => (locale === 'fr' ? fr : en)
    const created = await post(session, '/links', { action: 'create', code: 'Promo', target: external }, on)
    const page = await follow(session, created, on)
    expect(page).toContain(text('Short link created.', 'Lien court créé.'))
    const id = formValue(page, 'id')
    const moved = await post(session, '/links/Promo', { action: 'retarget', id, target: share.url }, on)
    const detail = await follow(session, moved, on)
    expect(detail).toContain(text('Short link updated.', 'Lien court modifié.'))
    expect(detail).toContain('<code>doc</code>')
    expect(detail).not.toContain(share.url)
    const list = await (await open(session, '/links', on)).text()
    expect(list).toContain('href="/links/Promo"')
    expect(list).not.toContain(redirects)
    const removed = await post(session, '/links/Promo', { action: 'delete', id }, on)
    expect(await follow(session, removed, on)).toContain(text('Short link deleted.', 'Lien court supprimé.'))
    expect(await outcomes()).toEqual([
      ['manage.short_link_create', 'allowed'],
      ['manage.short_link', 'allowed'],
      ['manage.short_link_action', 'allowed'],
      ['manage.short_link', 'allowed'],
      ['manage.short_links', 'allowed'],
      ['manage.short_link_action', 'allowed'],
      ['manage.short_links', 'allowed'],
    ])
    expect(lookups()).toHaveLength(7)
    expect(groupQueries()).toEqual([])
  })

  it('refuses stale, withdrawn, malformed and unavailable short-link forms without writing', async () => {
    const share = await shared(await document())
    await seedShort('deck', share.url)
    const session = await signedIn('bea', 'user-bea')
    const id = formValue(await (await open(session, '/links/deck')).text(), 'id')
    await db.prepare('DELETE FROM short_links').run()
    await seedShort('deck', share.url)
    const before = await state()
    const forms: Record<string, string>[] = [
      { action: 'retarget', id, target: external },
      { action: 'delete', id },
    ]
    for (const form of forms) expect((await post(session, '/links/deck', form)).status).toBe(404)
    const current = String(before.links[0].id)
    application.answer = confirm()
    for (const form of forms)
      expect((await post(session, '/links/deck', { ...form, id: current })).status).toBe(404)
    for (const path of ['/links/deck', '/links/free']) expect((await open(session, path)).status).toBe(404)
    application.answer = () => 'fail'
    for (const response of [
      await open(session, '/links'),
      await open(session, '/links/deck'),
      await post(session, '/links', { action: 'create', target: external }),
      await post(session, '/links/deck', { ...forms[1], id: current }),
    ]) {
      expect(response.status).toBe(503)
      expect(response.headers.get('Retry-After')).toBe('5')
    }
    const made = lookups().length
    expect((await post(session, '/links', { action: 'create' })).status).toBe(400)
    expect((await post(session, '/links/deck', { action: 'delete' })).status).toBe(400)
    expect((await post(session, redirects, { action: 'remove', fromPrefix: '/a/old/' })).status).toBe(400)
    // Without a short origin, the surface does not exist.
    const closed = { ...runtime, config: { ...runtime.config, shortOrigin: undefined } }
    expect((await open(session, '/links', closed)).status).toBe(404)
    expect((await post(session, '/links', { action: 'create', target: external }, closed)).status).toBe(404)
    expect(lookups()).toHaveLength(made)
    expect(await state()).toEqual(before)
  })

  it.each(['en', 'fr'] as const)(
    'administers redirects in %s and refuses a stale removal',
    async (locale) => {
      const id = await document()
      const other = await document('other')
      const session = await signedIn('cleo', 'user-cleo')
      const on = { ...runtime, config: { ...runtime.config, locale } }
      const text = (en: string, fr: string) => (locale === 'fr' ? fr : en)
      const add = (toPrefix: string) =>
        post(session, redirects, { action: 'add', fromPrefix: '/a/old/', toPrefix }, on)
      for (const response of [await open(session, redirects, on), await add('/a/doc/')])
        expect(response.status).toBe(403)
      expect((await state()).redirects).toEqual([])

      application.answer = administrator
      const page = await follow(session, await add('/a/doc/nested/'), on)
      expect(page).toContain(text('Redirect saved.', 'Redirection enregistrée.'))
      const stale = {
        action: 'remove',
        fromPrefix: formValue(page.slice(page.indexOf('forge-table')), 'fromPrefix'),
        targetId: formValue(page, 'targetId'),
        targetPath: formValue(page, 'targetPath'),
      }
      expect(stale).toMatchObject({ fromPrefix: '/a/old/', targetId: id, targetPath: 'nested/' })
      await follow(session, await add('/a/other/'), on)
      const replaced = await state()
      expect(await follow(session, await post(session, redirects, stale, on), on)).toContain(
        text('The change conflicts', 'Cette modification est incompatible'),
      )
      expect(await state()).toEqual(replaced)

      // The same session loses administration: its open page can no longer act.
      const removal = { ...stale, targetId: other, targetPath: '' }
      application.answer = manager
      expect((await post(session, redirects, removal, on)).status).toBe(403)
      application.answer = () => 'fail'
      expect((await post(session, redirects, removal, on)).status).toBe(503)
      expect(await state()).toEqual(replaced)
      application.answer = administrator
      expect(await follow(session, await post(session, redirects, removal, on), on)).toContain(
        text('Redirect removed.', 'Redirection supprimée.'),
      )
      expect((await state()).redirects).toEqual([])
      expect(new Set((await outcomes()).map(([operation]) => operation))).toEqual(
        new Set(['manage.redirects', 'manage.redirect_action']),
      )
      expect(lookups()).toHaveLength((await audits()).length)
      expect(groupQueries()).toEqual([])
    },
  )

  it('reads and writes nothing for a session ended during the lookup, on every page', async () => {
    const id = await document()
    await seedShort('deck', external)
    application.answer = confirm({ groups: [team], administration: { global: true, scopes: [] } })
    const before = await state()
    const comment = {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: manage, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ action: 'add', body: 'Late', target: { type: 'artefact' }, scope: 'internal' }),
    }
    const inRoom = { headers: { 'sec-fetch-site': 'same-origin' } }
    const requests: [string, RequestInit?][] = [
      ['/links'],
      ['/links/deck'],
      [redirects],
      ['/artefacts'],
      ['/groups?query=team'],
      ['/view/doc/comments', inRoom],
      ['/view/doc/comments', comment],
      ['/view/doc/notes?revision=1', inRoom],
    ]
    // The group search waits a second time for the application.
    const searching = await signedIn('ended-search', 'user-ended-search')
    application.during = async ({ path }) => {
      if (path.endsWith('/groups')) await db.prepare('UPDATE sessions SET revoked_at = 1').run()
    }
    const searched = await visit(searching, '/groups?query=team')
    application.during = undefined
    expect(searched.status).toBe(403)
    expect(await searched.text()).not.toContain('Label')
    application.calls.length = 0
    for (const [index, [path, init]] of requests.entries()) {
      const session = await signedIn(`ended-${index}`, `user-ended-${index}`)
      const made = lookups().length
      duringLookup(() => db.prepare('UPDATE sessions SET revoked_at = 1').run())
      const response = await visit(session, path, init)
      expect([path, lookups().length - made]).toEqual([path, 1])
      expect([path, response.status]).toEqual([path, path.includes('/notes') ? 404 : 403])
    }
    expect(groupQueries()).toEqual([])
    expect(await state()).toEqual(before)
    expect(
      await db.prepare('SELECT COUNT(*) AS n FROM comments WHERE artefact_id = ?').bind(id).first('n'),
    ).toBe(0)
  })
})
