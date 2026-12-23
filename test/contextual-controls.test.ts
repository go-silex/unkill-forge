import { describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { deleteArtefact } from '../src/core/artefacts'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db } from './actor-projection-helpers'
import { attached, contextualActor, contextualDocument } from './contextual-documents'
import { contextual, type Facts, type Sent } from './contextual-operation-harness'
import {
  audits,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// What Manage and MCP show and say about sharing under contract version 2, next to what the writes decide
// (contextual-sharing.test.ts).
setupStorage()
setupOidc()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const powers = { target_internal: true, open_identified: true, open_anonymous: true }
const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
const hidden = { ...partners, reference: 'grp-hidden' }
const team = { reference: 'grp-team', affiliation: 'internal', access: 'manager' } as const

type Group = {
  affiliation?: 'internal' | 'external'
  hidden?: boolean
  eligible?: boolean
  archived?: boolean
}
const directory: Record<string, Group> = {
  'grp-partners': {},
  'grp-others': {},
  'grp-elsewhere': { eligible: false },
  'grp-team': { affiliation: 'internal' },
  'grp-hidden': { hidden: true },
}

function installed() {
  const app: { facts: Partial<Facts>; down: boolean; during?: () => Promise<unknown> } = {
    facts: {},
    down: false,
  }
  const administration = { global: false, scopes: [] }
  const empty = { status: 'active', affiliation: 'internal', administration, groups: [], contexts: [] }
  const shown = (ref: string) => {
    const { affiliation = 'external', hidden, eligible = true, archived } = directory[ref] ?? { hidden: true }
    const active = ref in directory && !archived
    if (hidden) return { ref, discoverable: false, active }
    return {
      ref,
      discoverable: true,
      active,
      eligible: active && eligible,
      label: `Label ${ref}`,
      kind: 'team',
      affiliation,
    }
  }
  const { target, sent } = contextual(async ({ path, body }: Sent) => {
    if (!path.endsWith('/groups')) return { body: { ...body, facts: { ...empty, ...app.facts } } }
    await app.during?.()
    if (app.down) return { status: 503, body: {} }
    const { search, describe: refs, ...echo } = body as Record<string, unknown>
    if (refs) return { body: { ...body, groups: (refs as string[]).map(shown) } }
    const { text } = search as { text: string }
    const found = Object.keys(directory).filter((ref) => !directory[ref].hidden && ref.includes(text))
    return { body: { ...echo, groups: found.map(shown), next_cursor: null } }
  })
  const v2: Runtime = { ...target, config: { ...target.config, contractVersion: '2' } }
  const exchanges = () => sent.splice(0).map(({ path }) => path.split('/').at(-1))
  return { app, exchanges, target: v2 }
}

const stored = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
      db.prepare('SELECT * FROM share_links ORDER BY rowid'),
    ])
  ).map(({ results }) => results)
const granted = async () => {
  const { results } = await db
    .prepare('SELECT delegated_group AS ref, access FROM artefact_grants ORDER BY delegated_group')
    .all<{ ref: string; access: string }>()
  return results.map(({ ref, access }) => `${ref} ${access}`)
}
const seedLink = (id: string) =>
  db
    .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
      SELECT ?1, id, ?1, 'sealed', created_by, 1 FROM artefacts WHERE id = ?2`)
    .bind(crypto.randomUUID(), id)
    .run()

const owned = (subject: string) =>
  db
    .prepare('UPDATE artefacts SET owner_id = (SELECT id FROM members WHERE delegated_subject = ?)')
    .bind(subject)
    .run()

// The target with every access to the database observed: `change` runs right before the one at `at`, and
// `after` receives the SQL of that access and of those that follow.
function observed(target: Runtime, change: () => Promise<unknown>) {
  const step = { at: 0, seen: 0, after: [] as string[] }
  const inner = new WeakMap<object, { statement: D1PreparedStatement; sql: string }>()
  const reach = async (sql: string) => {
    step.seen += 1
    if (step.seen === step.at) await change()
    if (step.at && step.seen >= step.at) step.after.push(sql)
  }
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(_, property) {
        const value = Reflect.get(statement, property)
        if (property === 'bind') return (...values: unknown[]) => wrap(statement.bind(...values), sql)
        return async (...args: unknown[]) => {
          await reach(sql)
          return value.apply(statement, args)
        }
      },
    })
    inner.set(proxy, { statement, sql })
    return proxy
  }
  const DB = new Proxy(target.env.DB, {
    get(database, property) {
      if (property === 'prepare') return (sql: string) => wrap(database.prepare(sql), sql)
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const known = statements.map((statement) => inner.get(statement))
          await reach(known.map((entry) => entry?.sql).join(';'))
          return database.batch(statements.map((statement, index) => known[index]?.statement ?? statement))
        }
      const value = Reflect.get(database, property)
      return typeof value === 'function' ? value.bind(database) : value
    },
  })
  return { step, target: { ...target, env: { ...target.env, DB } } }
}

// Runs `request` once for each access it makes to the database, its author losing the Manager rank right
// before that access, and returns every answer given although the document was still read afterwards.
async function withdrawnAtEachRead<T>(target: Runtime, request: (target: Runtime) => Promise<T>) {
  const answers: T[] = []
  for (let at = 1; ; at++) {
    await owned('user-1')
    const { step, target: watched } = observed(target, () => owned('user-9'))
    step.at = at
    const answer = await request(watched)
    if (step.seen < at) return answers
    if (step.after.some((sql) => /\b(artefacts|artefact_grants|share_links)\b/.test(sql)))
      answers.push(answer)
  }
}

async function browser() {
  const session = await signedIn('member-1', 'user-1')
  const { app, exchanges, target } = installed()
  const read = async (response: Response) => ({
    status: response.status,
    location: response.headers.get('location'),
    html: await response.text(),
  })
  const get = async (path: string, through = target) => read(await visit(session, path, {}, through))
  const post = async (path: string, fields: [string, string][], through = target) =>
    read(await visit(session, path, { method: 'POST', body: new URLSearchParams(fields) }, through))
  // Submits the form of a page that carries `action`, as a browser does, with some of its choices replaced.
  const submit = async (html: string, action: string, choices: [string, string][] = []) => {
    const form = html
      .match(/<form[^>]*>[\s\S]*?<\/form>/g)
      ?.find((text) => text.includes(`value="${action}"`))
    if (!form) throw new Error(`No form for ${action}`)
    const decode = (value: string) => value.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
    const replaced = new Set(choices.map(([name]) => name))
    const fields: [string, string][] = []
    for (const [input] of form.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
      const name = /name="([^"]*)"/.exec(input)?.[1] ?? ''
      if (!replaced.has(name)) fields.push([name, decode(/value="([^"]*)"/.exec(input)?.[1] ?? '')])
    }
    for (const [, name, options] of form.matchAll(/<select name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) {
      const option =
        /<option value="([^"]*)" selected/.exec(options) ?? /<option value="([^"]*)"/.exec(options)
      if (!replaced.has(name)) fields.push([name, decode(option?.[1] ?? '')])
    }
    const path = /action="([^"]*)"/.exec(form)?.[1] ?? ''
    return post(path, [...fields, ...choices, ['action', action]])
  }
  return { app, exchanges, target, get, post, submit }
}
const option = (html: string, name: string, label: string) => {
  const select = new RegExp(`<select name="${name}"[^>]*>([\\s\\S]*?)</select>`).exec(html)?.[1] ?? ''
  return select.match(/<option[^>]*>[^<]*/g)?.find((text) => text.endsWith(`>${label}`))
}
const fact = (html: string, label: string) => new RegExp(`<dt>${label}</dt><dd>(\\w+)`).exec(html)?.[1]
// What a page says, piece by piece, for assertions only.
const text = (html: string) =>
  Array.from(html.matchAll(/>([^<]+)/g), ([, piece]) => piece.trim())
    .filter(Boolean)
    .join(' ')

describe('a document page', () => {
  it('shows receiving and opening as two facts, and gives neither to the other', async () => {
    const { app, get, submit, exchanges } = await browser()
    await contextualDocument({ slug: 'mine', context: a, owner: 'user-1' })
    await contextualDocument({ slug: 'theirs', context: a, owner: 'user-9', internalAccess: 'reader' })
    // A restricted owner; every power of B stays in B.
    app.facts = {
      contexts: [attached(a, { target_internal: true }), attached(b, { ...powers, receive_internal: true })],
    }
    const mine = (await get('/artefacts/mine')).html
    expect(mine).toContain(`<code dir="ltr">${a}</code>`)
    expect(mine).not.toContain(b)
    const labels = [
      'You receive its internal documents',
      'You can open documents to its internal audience',
      'You can open documents to external groups',
      'You can open documents to anyone, publicly or by link',
    ]
    expect(labels.map((label) => fact(mine, label))).toEqual(['No', 'Yes', 'No', 'No'])
    expect(option(mine, 'visibility', 'Public')).toContain('disabled')
    expect(option(mine, 'internalAccess', 'Reader')).not.toContain('disabled')
    for (const absent of ['create-share"', 'name="shareLink"']) expect(mine).not.toContain(absent)
    expect((await get('/artefacts/theirs')).status).toBe(404)

    const review = await submit(mine, 'review-access', [['internalAccess', 'reader']])
    expect(text(review.html)).toContain('Internal access None → Reader')
    expect((await submit(review.html, 'access')).status).toBe(303)
    expect(await db.prepare("SELECT internal_access FROM artefacts WHERE slug = 'mine'").first()).toEqual({
      internal_access: 'reader',
    })

    // Receiving, with every power, opens nothing on a document of someone else.
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const theirs = await get('/artefacts/theirs')
    expect(labels.map((label) => fact(theirs.html, label))).toEqual(['Yes', 'Yes', 'Yes', 'Yes'])
    expect(theirs.html).toContain('Only a Manager of this document can change who has access.')
    expect(theirs.html).not.toMatch(/value="(review-access|review-groups|create-share)"/)
    // No page asked the application about groups.
    expect(new Set(exchanges())).toEqual(new Set(['actor']))
  })

  it('offers no change of groups without a context, and hides a context from a detached Manager', async () => {
    const { app, get, post, submit } = await browser()
    const old = await contextualDocument({
      slug: 'old',
      context: null,
      owner: 'user-9',
      visibility: 'public',
      grants: [team],
    })
    await contextualDocument({ slug: 'far', context: b, owner: 'user-9', grants: [team] })
    // Global administration reaches both documents, with no attachment to B.
    app.facts = { administration: { global: true, scopes: [] }, contexts: [attached(a, powers)] }
    const page = (await get('/artefacts/old')).html
    expect(page).toContain('This document has no context.')
    expect(page).not.toMatch(/value="review-groups"|href="\/groups/)
    const before = await stored()
    const asked = await post('/artefacts/old/access', [
      ['action', 'review-groups'],
      ['artefactId', old],
    ])
    expect([asked.status, text(asked.html).includes('This document has no context')]).toEqual([403, true])
    expect((await get('/groups?artefact=old')).status).toBe(403)
    expect(await stored()).toEqual(before)
    const less = await submit(page, 'review-access', [['visibility', 'private']])
    expect((await submit(less.html, 'access')).status).toBe(303)
    const far = (await get('/artefacts/far')).html
    expect(far).toContain('You can still give access to an internal group')
    expect(far).not.toContain(b)
  })
})

describe('changing groups in Manage', () => {
  it('finds, reviews and confirms a replacement at an unchanged count, link included', async () => {
    const { app, get, submit, exchanges } = await browser()
    const id = await contextualDocument({
      slug: 'doc',
      context: a,
      owner: 'user-1',
      grants: [partners, hidden],
    })
    await seedLink(id)
    app.facts = { contexts: [attached(a, powers)] }
    const before = await stored()
    const found = await get('/groups?artefact=doc&query=grp')
    expect(text(found.html)).toMatch(/Label grp-elsewhere .{0,80}Unavailable for this document/)
    expect(found.html).not.toContain('grp-hidden')
    expect(found.html.match(/value="review-groups"/g)).toHaveLength(3)
    exchanges()
    const chosen = found.html.replace(/^[\s\S]*Label grp-others/, '')
    const edit = await submit(chosen, 'review-groups')
    expect(edit.status).toBe(200)
    expect(exchanges()).toEqual(['actor', 'groups'])
    expect(edit.html).not.toContain('grp-hidden')
    expect(text(edit.html)).toContain('1 grant to groups you cannot see')
    // Nothing is chosen for the new group until the person chooses.
    expect(edit.html).toMatch(/<option value="">Choose an access level/)

    const choices: [string, string][] = [
      [grantField, grantValue('grp-partners', 'remove')],
      [grantField, grantValue('grp-others', 'reader')],
      ['shareLink', 'create'],
    ]
    const review = await submit(edit.html, 'review-access', choices)
    const effects = text(review.html)
    for (const effect of [
      'Visibility Private, unchanged',
      /Label grp-partners .{0,40}Access removed/,
      /Label grp-others .{0,40}Added as Reader/,
      'Groups you cannot see 1 grant kept',
      '1 active link keeps working One new link',
    ])
      expect(effects).toMatch(effect)
    expect(await stored()).toEqual(before)

    const saved = await submit(review.html, 'access', [
      [grantField, grantValue('grp-others', 'reader')],
      [grantField, grantValue('grp-partners', 'remove')],
    ])
    expect(saved.location).toMatch(/^\/artefacts\/doc\?/)
    expect(await granted()).toEqual(['grp-hidden reader', 'grp-others reader'])
    const { results } = await db.prepare('SELECT id FROM share_links WHERE revoked_at IS NULL').all()
    expect(results).toHaveLength(2)
    expect(await db.prepare('SELECT visibility FROM artefacts').first('visibility')).toBe('private')
  })

  it('answers alike for every group it cannot add, and says when the power is the reason', async () => {
    const { app, post, get } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [hidden] })
    const choose = async (reference: string) => {
      const { status, html } = await post('/artefacts/doc/access', [
        ['action', 'review-groups'],
        ['artefactId', id],
        ['add', JSON.stringify(reference)],
      ])
      expect([status, html.includes(reference)]).toEqual([200, false])
      return text(html)
    }
    app.facts = { contexts: [attached(a, powers)] }
    const answers = new Set<string>()
    for (const reference of ['grp-hidden', 'grp-elsewhere', 'grp-unknown'])
      answers.add(await choose(reference))
    expect(answers.size).toBe(1)
    expect([...answers][0]).toContain('The group you chose cannot be added.')
    app.facts = { contexts: [attached(a, { target_internal: true }), attached(b, powers)] }
    expect(await choose('grp-others')).toContain('You cannot add this external group')
    const page = text((await get('/groups?artefact=doc')).html)
    expect(page.match(/you cannot open to external groups/g)).toHaveLength(3)
  })

  it('shows the current access after a concurrent change, and replays nothing', async () => {
    const { app, post, submit } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [attached(a, powers)] }
    const see: [string, string][] = [
      ['action', 'review-groups'],
      ['artefactId', id],
    ]
    const first = await post('/artefacts/doc/access', see)
    const remove: [string, string][] = [[grantField, grantValue('grp-partners', 'remove')]]
    const late = await submit(first.html, 'review-access', remove)
    // Another tab grants a second group first.
    const other = await post('/artefacts/doc/access', [...see, ['add', '"grp-others"']])
    const both: [string, string][] = [
      [grantField, grantValue('grp-partners', 'reader')],
      [grantField, grantValue('grp-others', 'reader')],
    ]
    const added = await submit(other.html, 'review-access', both)
    expect((await submit(added.html, 'access', both)).status).toBe(303)
    const before = await stored()
    for (const [html, action] of [
      [late.html, 'access'],
      [first.html, 'review-access'],
    ]) {
      const stale = await submit(html, action, remove)
      expect(stale.status).toBe(409)
      expect(text(stale.html)).toContain('Nothing was saved.')
      expect(stale.html).toContain('Label grp-others')
      // The refused choice is not carried over: the current level is what the form would submit.
      expect(option(stale.html, grantField, 'Reader')).toContain('selected')
      expect(await stored()).toEqual(before)
    }
  })

  it('tells a power lost since the review from an outage, and shows nothing after a lost rank', async () => {
    const { app, post, submit } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [attached(a, powers)] }
    const see: [string, string][] = [
      ['action', 'review-groups'],
      ['artefactId', id],
      ['add', '"grp-others"'],
    ]
    const edit = await post('/artefacts/doc/access', see)
    const both: [string, string][] = [
      [grantField, grantValue('grp-partners', 'reader')],
      [grantField, grantValue('grp-others', 'reader')],
    ]
    const review = await submit(edit.html, 'review-access', both)
    const before = await stored()
    app.facts = { contexts: [attached(a), attached(b, powers)] }
    const refused = await submit(review.html, 'access', both)
    expect(refused.status).toBe(403)
    expect(text(refused.html)).toContain('This is a refusal, not an outage.')
    app.facts = { contexts: [attached(a, powers)] }
    app.down = true
    for (const outage of [
      await submit(review.html, 'access', both),
      await post('/artefacts/doc/access', see),
    ]) {
      expect(outage.status).toBe(503)
      expect(text(outage.html)).toContain('This is not a refusal.')
      expect(outage.html).not.toContain('grp-')
    }
    app.down = false
    expect(await stored()).toEqual(before)
    app.during = () =>
      db
        .prepare('UPDATE artefacts SET owner_id = (SELECT id FROM members WHERE id <> owner_id LIMIT 1)')
        .run()
    for (const step of [
      () => post('/artefacts/doc/access', see),
      () => submit(edit.html, 'review-access', both),
      () => submit(review.html, 'access', both),
    ]) {
      const lost = await step()
      expect([lost.status, lost.html.includes('grp-')]).toEqual([404, false])
    }
    expect((await granted()).length).toBe(1)
  })

  it('reports a saved change that takes the person’s own access away', async () => {
    const { app, get, submit } = await browser()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-9', internalAccess: 'manager' })
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const managed = (await get('/artefacts/doc')).html
    const lower = await submit(managed, 'review-access', [
      ['internalAccess', 'reader'],
      ['shareLink', 'create'],
    ])
    const kept = await submit(lower.html, 'access')
    expect(kept.location).toMatch(/^\/artefacts\/doc\?/)
    const reader = await get(kept.location ?? '')
    expect(text(reader.html)).toContain('no longer manage it. A share link was also created')
    expect(reader.html).not.toContain('/s/doc/')
    await db.prepare("UPDATE artefacts SET internal_access = 'manager'").run()
    const page = (await get('/artefacts/doc')).html
    const review = await submit(page, 'review-access', [['internalAccess', 'none']])
    expect(text(review.html)).toContain('you may lose this document')
    const saved = await submit(review.html, 'access')
    expect(saved.location).toMatch(/^\/artefacts\?/)
    const next = await get(saved.location ?? '')
    expect(text(next.html)).toContain('Access updated. You no longer have access to this document.')
    expect((await get('/artefacts/doc')).status).toBe(404)
  })

  it('writes a reduction only against the access that was reviewed', async () => {
    const { app, get, submit } = await browser()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', internalAccess: 'manager' })
    app.facts = { contexts: [attached(a, powers)] }
    const page = (await get('/artefacts/doc')).html
    const review = await submit(page, 'review-access', [['internalAccess', 'reader']])
    expect(text(review.html)).toContain('Internal access Manager → Reader')
    // Someone else closes it before the confirmation, which would now open it again.
    await db.prepare("UPDATE artefacts SET internal_access = 'none'").run()
    const before = await stored()
    const late = await submit(review.html, 'access')
    expect(late.location).toMatch(/^\/artefacts\/doc\?/)
    expect(text((await get(late.location ?? '')).html)).toContain(
      'Access changed since you last saw it. Nothing was saved.',
    )
    expect(await stored()).toEqual(before)
    // A public document made private meanwhile is not reopened by a review of something else either.
    const again = await submit(page, 'review-access', [['visibility', 'public']])
    await db.prepare("UPDATE artefacts SET internal_access = 'editor'").run()
    await submit(again.html, 'access')
    expect(await db.prepare('SELECT visibility FROM artefacts').first('visibility')).toBe('private')
  })

  it('reviews no change that the limits of the write refuse', async () => {
    const { app, get, post, submit } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [attached(a, powers)] }
    const edit = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
      ['add', '"grp-others"'],
    ])
    const editor = await submit(edit.html, 'review-access', [
      [grantField, grantValue('grp-others', 'editor')],
    ])
    expect([editor.status, editor.html]).toEqual([303, ''])
    expect(editor.location).toMatch(/^\/artefacts\/doc\?/)
    for (let link = 0; link < 100; link++) await seedLink(id)
    const page = (await get('/artefacts/doc')).html
    const full = await submit(page, 'review-access', [['shareLink', 'create']])
    expect(text((await get(full.location ?? '')).html)).toContain('maximum number of active share links')
    expect(await granted()).toEqual([])
  })

  it('tells groups apart by affiliation, and an archived grant from access', async () => {
    const { app, post, submit } = await browser()
    directory['grp-partners'].archived = true
    directory['grp-hidden'].archived = true
    try {
      const reader = { ...team, access: 'reader' } as const
      const id = await contextualDocument({
        slug: 'doc',
        context: a,
        owner: 'user-1',
        grants: [partners, hidden, reader],
      })
      app.facts = { contexts: [attached(a, powers)] }
      const edit = await post('/artefacts/doc/access', [
        ['action', 'review-groups'],
        ['artefactId', id],
      ])
      expect(text(edit.html)).toMatch(/grp-partners · External .*grp-team · Internal/)
      const review = await submit(edit.html, 'review-access', [
        [grantField, grantValue('grp-partners', 'reader')],
        [grantField, grantValue('grp-team', 'editor')],
      ])
      const effects = text(review.html)
      expect(effects).toMatch(/grp-partners · External Reader, unchanged · archived, gives no access/)
      expect(effects).toMatch(/grp-team · Internal Reader → Editor (?!·)/)
      expect(effects).toContain('1 grant kept · 1 archived, giving no access')
    } finally {
      directory['grp-partners'].archived = undefined
      directory['grp-hidden'].archived = undefined
    }
  })

  it('searches for the document it started from, and shows nothing once its Manager rank is lost', async () => {
    const { app, get } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [attached(a, powers)] }
    const page = (await get('/artefacts/doc')).html
    const link = /href="(\/groups\?[^"]*)"/.exec(page)?.[1].replaceAll('&amp;', '&') ?? ''
    expect(link).toContain(id)
    const listing = (await get(link)).html
    expect(listing).toContain('grp-others')
    expect(listing).toContain(`<input type="hidden" name="artefactId" value="${id}"/>`)
    // Another document of the same Manager takes the slug.
    await db.prepare("UPDATE artefacts SET slug = 'moved'").run()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const reused = await get(link)
    expect([reused.status, reused.html.includes('grp-')]).toEqual([409, false])
    app.during = () =>
      db
        .prepare('UPDATE artefacts SET owner_id = (SELECT id FROM members WHERE id <> owner_id LIMIT 1)')
        .run()
    await contextualDocument({ slug: 'other', context: a, owner: 'user-9' })
    const lost = await get('/groups?artefact=doc')
    expect([lost.status, lost.html.includes('grp-')]).toEqual([404, false])
  })

  it.each([0, 100])('tells a former Manager who still reads nothing, at %i active links', async (links) => {
    const { app, get, post } = await browser()
    const id = await contextualDocument({
      slug: 'doc',
      context: a,
      owner: 'user-1',
      internalAccess: 'reader',
      grants: [partners],
    })
    for (let link = 0; link < links; link++) await seedLink(id)
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const see = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
    ])
    const presentation = /name="presentation" value="([^"]*)"/.exec(see.html)?.[1] ?? ''
    expect(presentation).not.toBe('')
    const own = () => owned('user-1')
    const before = await stored()
    app.during = () => owned('user-9')
    await contextualActor('user-9')
    const change = (reference: string, token: string): [string, string][] => [
      ['artefactId', id],
      ['visibility', ''],
      ['internalAccess', ''],
      ['presentation', token],
      ['shareLink', 'create'],
      [grantField, grantValue('grp-partners', 'reader')],
      [grantField, grantValue(reference, 'reader')],
    ]
    const answers = new Set<string>()
    for (const reference of ['grp-others', 'grp-elsewhere', 'grp-hidden'])
      for (const shown of [presentation, 'none'])
        for (const [path, action] of [
          ['/artefacts/doc/access', 'review-access'],
          ['/artefacts/doc', 'access'],
        ]) {
          await own()
          const { status, location, html } = await post(path, [
            ...change(reference, shown),
            ['action', action],
          ])
          expect([status, location]).toEqual([404, null])
          answers.add(text(html))
        }
    expect(answers.size).toBe(1)
    await own()
    const search = await get('/groups?artefact=doc')
    expect([search.status, search.html.includes('grp-')]).toEqual([403, false])
    await own()
    expect(await stored()).toEqual(before)
  })

  it.each([
    [99, 'no group', []],
    [100, 'no group', []],
    [99, 'a group', [partners]],
    [100, 'a group', [partners]],
  ])('checks the rank after everything it reads, at %i active links with %s', async (links, _, grants) => {
    const { app, get, post, target } = await browser()
    const seed = { slug: 'doc', context: a, owner: 'user-1', internalAccess: 'reader' } as const
    const id = await contextualDocument({ ...seed, grants: [...grants] })
    for (let link = 0; link < links; link++) await seedLink(id)
    await contextualActor('user-9')
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const form: [string, string][] = [
      ['artefactId', id],
      ['visibility', ''],
      ['internalAccess', ''],
    ]
    const added: [string, string] = [grantField, grantValue('grp-others', 'reader')]
    const linked: [string, string] = ['shareLink', 'create']
    const access = '/artefacts/doc/access'
    const requests: [string, [string, string][]][] = [
      [
        access,
        [
          ['action', 'review-groups'],
          ['artefactId', id],
        ],
      ],
      [access, [...form, ['action', 'review-access']]],
      [access, [...form, linked, ['action', 'review-access']]],
      [access, [...form, linked, added, ['presentation', 'none'], ['action', 'review-access']]],
      ['/artefacts/doc', [...form, linked, added, ['presentation', 'none'], ['action', 'access']]],
    ]
    // At the limit, this one is refused by its batch.
    if (links === 100) requests.push(['/artefacts/doc', [...form, linked, ['action', 'access']]])
    const before = await stored()
    for (const [path, fields] of requests) {
      const answers = await withdrawnAtEachRead(target, (through) => post(path, fields, through))
      expect(answers.length).toBeGreaterThan(1)
      expect(answers.map(({ status, location }) => [status, location])).toEqual(
        answers.map(() => [404, null]),
      )
      expect(new Set(answers.map(({ html }) => text(html))).size).toBe(1)
    }
    const searches = await withdrawnAtEachRead(target, (through) => get('/groups?artefact=doc', through))
    expect(searches.length).toBeGreaterThan(1)
    for (const { status, html } of searches) expect([status, html.includes('grp-')]).toEqual([403, false])
    await owned('user-1')
    expect(await stored()).toEqual(before)
  })

  it('says only that the application is unavailable when the rank is lost during an outage', async () => {
    const { app, post } = await browser()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    await contextualActor('user-9')
    app.facts = { contexts: [attached(a, powers)] }
    app.down = true
    app.during = () => owned('user-9')
    const { status, html } = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
    ])
    expect([status, html.includes('grp-')]).toEqual([503, false])
  })

  it('serves these steps under contract version 2 only', async () => {
    const session = await signedIn('member-1', 'user-1')
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const body = new URLSearchParams({ action: 'review-groups', artefactId: id })
    const count = (await audits()).length
    const response = await visit(session, '/artefacts/doc/access', {
      method: 'POST',
      body,
      headers: { origin: runtime.config.manageOrigin },
    })
    expect(response.status).toBe(404)
    expect(await audits()).toHaveLength(count)
  })
})

it('says what a restore brings back, and when a power is missing', async () => {
  const { app, get } = await browser()
  const administration = { global: true, scopes: [] }
  const admin = await contextualActor('user-1', { administration })
  const id = await contextualDocument({
    slug: 'gone',
    context: a,
    owner: 'user-9',
    internalAccess: 'reader',
    grants: [partners],
  })
  await seedLink(id)
  await db
    .prepare(`INSERT INTO short_links (id, code, share_link_id, created_by, created_at, updated_by, updated_at)
      SELECT 'short-1', 'trail', id, created_by, 1, created_by, 1 FROM share_links`)
    .run()
  await deleteArtefact(runtime, admin, 'gone', id)
  app.facts = { administration, contexts: [attached(a, powers)] }
  const allowed = text((await get('/admin/deleted')).html)
  expect(allowed).toContain(
    'Restoring brings back: Internal access (Reader), Group access, Share links (1), Short links to them (1).',
  )
  expect(allowed).not.toContain('The restore will be refused')
  app.facts = {
    administration,
    contexts: [attached(a, { ...powers, open_anonymous: false }), attached(b, powers)],
  }
  const refused = (await get('/admin/deleted')).html
  expect(text(refused)).toContain('The restore will be refused')
  expect(refused).not.toContain('grp-')
})

async function connection() {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'user-1')
  return (await tokens(await (await authorize(send, person, false)).exchange())).access_token
}

it('announces in MCP the rules that the core applies', async () => {
  const { app, target } = installed()
  app.facts = { contexts: [attached(a)] }
  const response = await mcp(await token('user-1'), 'tools', {}, 'tools/list', target)
  const { result } = await response.json<{
    result: { tools: { name: string; description: string; inputSchema: object }[] }
  }>()
  const tools = new Map(result.tools.map((entry) => [entry.name, entry]))
  expect(tools.get('list_groups')?.inputSchema).toMatchObject({ required: ['slug'] })
  expect(tools.get('set_audience')?.description).toContain('a new internal group needs none')
  for (const name of ['set_visibility', 'create_share_link', 'create_short_link', 'update_short_link'])
    expect(tools.get(name)?.description).toContain('sharing.openings.anonymous')
})

describe.each([
  ['a personal token', () => token('user-1')],
  ['OAuth', connection],
] as const)('MCP with %s', (_, connect) => {
  it.each([0, 100])('tells a former Manager who still reads nothing, at %i active links', async (links) => {
    const bearer = await connect()
    const { app, target } = installed()
    const call = async (name: string, args: object) =>
      toolResult(await mcp(bearer, name, args, 'tools/call', target))
    const seed = { slug: 'doc', context: a, owner: 'user-1', internalAccess: 'reader' } as const
    const id = await contextualDocument({ ...seed, grants: [partners] })
    for (let link = 0; link < links; link++) await seedLink(id)
    await contextualActor('user-9')
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const { presentation } = (await call('set_audience', { slug: 'doc', groups: [] })).value.audience
    const before = await stored()
    app.during = () => owned('user-9')
    const refusals = new Set<string>()
    for (const reference of ['grp-others', 'grp-elsewhere', 'grp-hidden'])
      for (const shown of [presentation, undefined]) {
        const groups = ['grp-partners', reference].map((ref) => ({ reference: ref, access: 'reader' }))
        await owned('user-1')
        const { value } = await call('set_audience', { slug: 'doc', groups, presentation: shown })
        refusals.add(JSON.stringify(value))
      }
    await owned('user-1')
    refusals.add(JSON.stringify((await call('list_groups', { slug: 'doc' })).value))
    expect(refusals.size).toBe(1)
    expect(JSON.parse([...refusals][0])).toEqual({ error: 'forbidden', message: expect.any(String) })
    expect([...refusals][0]).not.toMatch(/grp-|100/)
    await owned('user-1')
    expect(await stored()).toEqual(before)
  })

  it.each([
    ['no group', []],
    ['a group', [partners]],
  ])('checks the rank after everything it reads, with %s', async (_, grants) => {
    const bearer = await connect()
    const { app, target } = installed()
    const seed = { slug: 'doc', context: a, owner: 'user-1', internalAccess: 'reader' } as const
    await contextualDocument({ ...seed, grants: [...grants] })
    await contextualActor('user-9')
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const before = await stored()
    const groups = [{ reference: 'grp-elsewhere', access: 'reader' }]
    for (const [name, args] of [
      ['set_audience', { slug: 'doc', groups: [] }],
      ['set_audience', { slug: 'doc', groups }],
      ['list_groups', { slug: 'doc' }],
    ] as const) {
      const answers = await withdrawnAtEachRead(target, async (through) =>
        toolResult(await mcp(bearer, name, args, 'tools/call', through)),
      )
      expect(answers.length).toBeGreaterThan(1)
      for (const { value } of answers)
        expect(value).toEqual({ error: 'forbidden', message: expect.any(String) })
    }
    await owned('user-1')
    expect(await stored()).toEqual(before)
  })

  it('reports as done a change that ends the Manager access of its author', async () => {
    const bearer = await connect()
    const { app, target } = installed()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-9', internalAccess: 'manager' })
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    const args = { slug: 'doc', internalAccess: 'reader' }
    const { value } = await toolResult(await mcp(bearer, 'set_audience', args, 'tools/call', target))
    expect(value).toEqual({ visibility: 'private', internalAccess: 'reader' })
    const again = await toolResult(await mcp(bearer, 'set_audience', args, 'tools/call', target))
    expect(again.value.error).toBe('forbidden')
  })

  it('gives the same facts, choices and refusals as Manage', async () => {
    const bearer = await connect()
    const { app, exchanges, target } = installed()
    const call = async (name: string, args: object) =>
      toolResult(await mcp(bearer, name, args, 'tools/call', target))
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [hidden] })
    await contextualDocument({ slug: 'theirs', context: a, owner: 'user-9', internalAccess: 'editor' })
    app.facts = { contexts: [attached(a, { target_internal: true }), attached(b, powers)] }
    expect((await call('get_artefact', { slug: 'doc' })).value.sharing).toEqual({
      attachment: 'attached',
      context: { ref: a, kind: 'unit' },
      receivesInternal: false,
      openings: { internal: true, identified: false, anonymous: false },
    })
    exchanges()
    const list = async (slug: string, query?: string) => (await call('list_groups', { slug, query })).value
    const { groups } = await list('doc', 'grp')
    const choices = groups.map((group: { reference: string; addable: boolean; reason?: string }) => [
      group.reference,
      group.reason ?? group.addable,
    ])
    expect(choices).toEqual([
      ['grp-partners', 'power_missing'],
      ['grp-others', 'power_missing'],
      ['grp-elsewhere', 'power_missing'],
      ['grp-team', true],
    ])
    expect(exchanges()).toEqual(['actor', 'groups'])
    const link = (await call('create_share_link', { slug: 'doc' })).value
    expect(link).toMatchObject({ error: 'forbidden', reason: 'power_missing' })
    expect(link.explanation.fr).toContain('C’est un refus, pas une panne.')
    expect(link).not.toHaveProperty('retryable')

    // Someone who only receives the document searches nothing, and the application is not asked.
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    exchanges()
    expect((await list('theirs')).error).toBe('forbidden')
    expect((await list('missing')).error).toBe('not_found')
    expect(exchanges()).toEqual(['actor', 'actor'])
    expect((await list('doc', 'elsewhere')).groups).toMatchObject([
      { addable: false, reason: 'target_not_eligible' },
    ])
    // The confirmed change of a group that is not a possible recipient names neither the group nor why.
    const shown = (await call('set_audience', { slug: 'doc', groups: [] })).value
    expect(shown.reason).toBe('audience_changed')
    const refusals = new Set<string>()
    for (const reference of ['grp-elsewhere', 'grp-hidden', 'grp-unknown']) {
      const groups = [{ reference, access: 'reader' }]
      const { presentation } = shown.audience
      const { value } = await call('set_audience', { slug: 'doc', groups, presentation })
      expect(value).toMatchObject({ error: 'invalid_input', reason: 'target_not_eligible' })
      refusals.add(JSON.stringify(value))
    }
    expect(refusals.size).toBe(1)
    app.down = true
    expect(await list('doc')).toMatchObject({ error: 'unavailable', retryable: true })
    app.down = false
    app.during = () =>
      db
        .prepare("UPDATE artefacts SET owner_id = (SELECT owner_id FROM artefacts WHERE slug = 'theirs')")
        .run()
    expect(await list('doc')).toEqual({ error: 'not_found', message: expect.any(String) })
  })
})
