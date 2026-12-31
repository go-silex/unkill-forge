import { describe, expect, it, vi } from 'vitest'
import { deleteArtefact, restoreDeletedArtefact } from '../src/core/artefacts'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db, inheriting } from './actor-projection-helpers'
import { delegatedActor, delegatedDocument, deletion } from './delegated-documents'
import { type Facts, replying, type Sent } from './delegated-examples-harness'
import {
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { observed, owned, withdrawnAtEachRead } from './delegated-release-harness'
import { documentPage, setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// What Manage and MCP show and say about sharing, next to what the writes decide (delegated-sharing.test.ts)
// and what the core releases (delegated-release.test.ts).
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
  const app: {
    facts: Partial<Facts>
    down: boolean
    mismatch?: boolean
    looked?: () => Promise<unknown>
    asked: string[]
    during?: () => Promise<unknown>
  } = {
    facts: {},
    down: false,
    asked: [],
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
  const { target, sent } = replying(async ({ path, body }: Sent) => {
    if (!path.endsWith('/groups')) {
      await app.looked?.()
      return { body: { ...body, facts: { ...empty, ...app.facts } } }
    }
    app.asked.push(String(body.context))
    await app.during?.()
    if (app.down) return { status: 503, body: {} }
    const { search, describe: refs, ...echo } = body as Record<string, unknown>
    if (app.mismatch) return { status: 403, body: { ...echo, error: { class: 'identity_mismatch' } } }
    if (refs) return { body: { ...body, groups: (refs as string[]).map(shown) } }
    const { text } = search as { text: string }
    const found = Object.keys(directory).filter((ref) => !directory[ref].hidden && ref.includes(text))
    return { body: { ...echo, groups: found.map(shown), next_cursor: null } }
  })
  const exchanges = () => sent.splice(0).map(({ path }) => path.split('/').at(-1))
  return { app, exchanges, target }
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
  it('shows the inherited rank and each opening as separate facts, and gives neither to the other', async () => {
    const { app, get, exchanges } = await browser()
    await delegatedDocument({ slug: 'mine', context: a, owner: 'user-1' })
    await delegatedDocument({ slug: 'theirs', context: a, owner: 'user-9' })
    // An owner without a rank; every power of B, and the rank, stay in B.
    app.facts = {
      contexts: [
        inheriting(a, { target_internal: true }),
        inheriting(b, { ...powers, inherited_rank: 'reader' }),
      ],
    }
    const mine = (await get(documentPage('mine'))).html
    expect(mine).toContain(`<code dir="ltr">${a}</code>`)
    expect(mine).not.toContain(b)
    expect(mine).toContain('the people with a role in its context')
    expect(mine).toContain('its owner while attached to its context')
    await db.prepare("UPDATE artefacts SET inherits_access = 0 WHERE slug = 'mine'").run()
    const apart = (await get(documentPage('mine'))).html
    expect(apart).not.toContain('the people with a role in its context')
    expect(apart).toContain('its owner while attached to its context')
    const labels = [
      'Your role',
      'You can open documents to its internal people, one of the powers needed to create or restore one',
      'You can open documents to external groups',
      'You can open documents to anyone, publicly or by link',
    ]
    expect(labels.map((label) => fact(mine, label))).toEqual(['None', 'Yes', 'No', 'No'])
    expect(option(mine, 'visibility', 'Public')).toContain('disabled')
    for (const absent of ['create-share"', 'name="shareLink"']) expect(mine).not.toContain(absent)
    expect((await get(documentPage('theirs'))).status).toBe(404)

    // A rank, with every power, opens nothing on a document of someone else.
    app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
    const theirs = await get(documentPage('theirs'))
    expect(labels.map((label) => fact(theirs.html, label))).toEqual(['Reader', 'Yes', 'Yes', 'Yes'])
    expect(theirs.html).toContain('Only a Manager of this document can change who has access.')
    expect(theirs.html).toMatch(/(At least one|No) external group has access\./)
    expect(theirs.html).not.toContain('Manage access')
    expect(theirs.html).toContain('It does not show comments or details.')
    expect(theirs.html).not.toMatch(/value="(review-access|review-groups|create-share)"/)
    // No page asked the application about groups.
    expect(new Set(exchanges())).toEqual(new Set(['actor', 'subjects']))
  })

  it('names the owner of a document without a context, or detached from it, only as a possible reader', async () => {
    const { app, get } = await browser()
    app.facts = { groups: ['grp-team'] }
    const grants = [{ ...team, access: 'reader' as const }]
    await delegatedDocument({ slug: 'old', context: null, owner: 'user-9', grants })
    await delegatedDocument({ slug: 'far', context: b, owner: 'user-9', grants })
    // The same words for both: the page does not say which one this reader sees.
    for (const slug of ['old', 'far']) {
      const { html } = await get(documentPage(slug, 'share'))
      expect(html).toContain('its owner if they still have access')
      expect(html).toContain('the people with a role in its context, if it has one')
      expect(html).not.toContain('its owner while attached')
    }
  })

  it('offers no change of groups without a context, and hides a context from a detached Manager', async () => {
    const { app, get, post, submit } = await browser()
    const old = await delegatedDocument({
      slug: 'old',
      context: null,
      owner: 'user-9',
      visibility: 'public',
      grants: [team],
    })
    await delegatedDocument({ slug: 'far', context: b, owner: 'user-9', grants: [team] })
    // Global administration reaches both documents, with no attachment to B.
    app.facts = { administration: { global: true, scopes: [] }, contexts: [inheriting(a, powers)] }
    const page = (await get(documentPage('old'))).html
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
    const far = (await get(documentPage('far'))).html
    expect(far).toContain('You can still give access to an internal group')
    expect(far).not.toContain(b)
  })
})

describe('changing groups in Manage', () => {
  it('finds, reviews and confirms a replacement at an unchanged count, link included', async () => {
    const { app, get, submit, exchanges } = await browser()
    const id = await delegatedDocument({
      slug: 'doc',
      context: a,
      owner: 'user-1',
      grants: [partners, hidden],
    })
    await seedLink(id)
    app.facts = { contexts: [inheriting(a, powers)] }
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
    // The step opens in the room with every panel, so that leaving it for another keeps the document.
    for (const name of ['comments', 'share', 'details'])
      expect(edit.html).toContain(`id="forge-room-panel-${name}"`)
    expect(text(edit.html)).toContain('1 group you cannot see is on the access list')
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
      'Visibility Not public, unchanged',
      /Label grp-partners .{0,40}Access removed/,
      /Label grp-others .{0,40}Added as Reader/,
      'Groups you cannot see 1 group kept',
      '1 active link keeps working One new share link',
    ])
      expect(effects).toMatch(effect)
    expect(await stored()).toEqual(before)

    const saved = await submit(review.html, 'access', [
      [grantField, grantValue('grp-others', 'reader')],
      [grantField, grantValue('grp-partners', 'remove')],
    ])
    expect(saved.location).toMatch(/^\/view\/doc\?_forge_room=1&panel=share&flash-id=/)
    expect(text((await get(saved.location ?? '')).html)).toContain(
      'Access level: Internal. Still open outside through any client group still active and share links.',
    )
    expect(await granted()).toEqual(['grp-hidden reader', 'grp-others reader'])
    const { results } = await db.prepare('SELECT id FROM share_links WHERE revoked_at IS NULL').all()
    expect(results).toHaveLength(2)
    expect(await db.prepare('SELECT visibility FROM artefacts').first('visibility')).toBe('private')
  })

  it.each([
    ['review-groups', []],
    ['review-access', [['visibility', 'private']]],
  ] as [string, [string, string][]][])(
    'never shows the room of another document around %s',
    async (action, change) => {
      const { app, post } = await browser()
      const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
      await delegatedDocument({ slug: 'successor', context: a, owner: 'user-1' })
      app.facts = { contexts: [inheriting(a, powers)] }
      const ask = () => post('/artefacts/doc/access', [['action', action], ['artefactId', id], ...change])
      expect((await ask()).html).toContain('forge-room')
      // The slug names another document once the step is decided, before the room loads.
      const [prepare, batch] = [db.prepare.bind(db), db.batch.bind(db)]
      let [loading, moved] = [false, false]
      vi.spyOn(db, 'prepare').mockImplementation((sql) => {
        loading ||= sql.includes(' AS hasNotes FROM artefacts a ')
        return prepare(sql)
      })
      vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
        if (loading && !moved) {
          moved = true
          await prepare("UPDATE artefacts SET slug = 'former' WHERE slug = 'doc'").run()
          await prepare("UPDATE artefacts SET slug = 'doc' WHERE slug = 'successor'").run()
        }
        return batch(statements)
      })
      const { status, html } = await ask().finally(() => vi.restoreAllMocks())
      expect([moved, status, html.includes('forge-room')]).toEqual([true, 404, false])
    },
  )

  it('answers alike for every group it cannot add, and says when the power is the reason', async () => {
    const { app, post, get } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [hidden] })
    const choose = async (reference: string) => {
      const { status, html } = await post('/artefacts/doc/access', [
        ['action', 'review-groups'],
        ['artefactId', id],
        ['add', JSON.stringify(reference)],
      ])
      expect([status, html.includes(reference)]).toEqual([200, false])
      return text(html)
    }
    app.facts = { contexts: [inheriting(a, powers)] }
    const answers = new Set<string>()
    for (const reference of ['grp-hidden', 'grp-elsewhere', 'grp-unknown'])
      answers.add(await choose(reference))
    expect(answers.size).toBe(1)
    expect([...answers][0]).toContain('The group you chose cannot be added.')
    app.facts = { contexts: [inheriting(a, { target_internal: true }), inheriting(b, powers)] }
    expect(await choose('grp-others')).toContain('You cannot add this external group')
    const page = text((await get('/groups?artefact=doc')).html)
    expect(page.match(/you cannot open to external groups/g)).toHaveLength(3)
  })

  it('shows the current access after a concurrent change, and replays nothing', async () => {
    const { app, post, submit } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [inheriting(a, powers)] }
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
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [inheriting(a, powers)] }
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
    app.facts = { contexts: [inheriting(a), inheriting(b, powers)] }
    const refused = await submit(review.html, 'access', both)
    expect(refused.status).toBe(403)
    expect(text(refused.html)).toContain('This is a refusal, not an outage.')
    app.facts = { contexts: [inheriting(a, powers)] }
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
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-9', grants: [team] })
    const groups = ['grp-team']
    app.facts = { groups, contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
    const edit = async () => submit((await get(documentPage('doc'))).html, 'review-groups')
    const lower = await submit((await edit()).html, 'review-access', [
      [grantField, grantValue('grp-team', 'reader')],
      ['shareLink', 'create'],
    ])
    const kept = await submit(lower.html, 'access')
    expect(kept.location).toMatch(/^\/view\/doc\?_forge_room=1&panel=share&flash-id=/)
    const reader = await get(kept.location ?? '')
    expect(text(reader.html)).toContain('no longer manage it. A share link was also created')
    expect(reader.html).not.toContain('/s/doc/')
    // Without a rank in the context, the group is all that gives this person the document.
    await db.prepare("UPDATE artefact_grants SET access = 'manager'").run()
    app.facts = { groups, contexts: [inheriting(a, powers)] }
    const review = await submit((await edit()).html, 'review-access', [
      [grantField, grantValue('grp-team', 'remove')],
    ])
    expect(text(review.html)).toContain('you may lose this document')
    const saved = await submit(review.html, 'access')
    expect(saved.location).toMatch(/^\/artefacts\?/)
    const next = await get(saved.location ?? '')
    expect(text(next.html)).toContain('Access saved. You no longer have access to this document.')
    expect((await get(documentPage('doc'))).status).toBe(404)
  })

  const everyone = 'Everyone inside, with usual rights'
  const chosen = 'Only the people and groups chosen here'
  it('limits a document to those chosen for it, after a review of what stays open', async () => {
    const { app, get, submit } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    await seedLink(id)
    app.facts = { contexts: [inheriting(a, powers)] }
    const page = (await get(documentPage('doc', 'share'))).html
    expect(option(page, 'inheritsAccess', everyone)).toContain('value="" selected')
    // Its own card, between inside and outside, which still says that a client group reads.
    const cards = ['In the team', 'Manage access', 'Outside the team'].map((title) =>
      page.indexOf(`<h3>${title}</h3>`),
    )
    expect(cards[0]).toBeGreaterThan(-1)
    expect(cards).toEqual(cards.toSorted((left, right) => left - right))
    expect(text(page.slice(cards[2]))).toContain('At least one external group has access. Manage access')
    expect(text(page)).toContain('the owner, while attached to the context, can still read the document')
    const review = await submit(page, 'review-access', [['inheritsAccess', 'off']])
    for (const shown of [
      `Access inside ${everyone} → ${chosen} Visibility Not public, unchanged`,
      'All groups kept Share links 1 active link keeps working',
      'the owner, while attached to the context, can still read the document',
      'you may lose this document',
    ])
      expect(text(review.html)).toContain(shown)
    const inherits = () => db.prepare('SELECT inherits_access FROM artefacts').first('inherits_access')
    expect(await inherits()).toBe(1)
    const saved = await submit(review.html, 'access')
    expect(await inherits()).toBe(0)
    const after = (await get(saved.location ?? '')).html
    expect(text(after)).toContain(
      'Access saved. Access level: Private. Still open outside through any client group still active and share links.',
    )
    expect(option(after, 'inheritsAccess', chosen)).toContain('value="" selected')
    // Another choice leaves this one alone.
    const other = await submit(after, 'review-access', [['visibility', 'public']])
    expect(text(other.html)).toContain(`Access inside ${chosen}, unchanged`)
    await submit(other.html, 'access')
    expect(await inherits()).toBe(0)
  })

  it('says why access inside cannot be opened, and refuses it anyway', async () => {
    const { app, get, submit } = await browser()
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    await db.prepare('UPDATE artefacts SET inherits_access = 0').run()
    app.facts = { contexts: [inheriting(a, { ...powers, target_internal: false })] }
    const page = (await get(documentPage('doc', 'share'))).html
    expect(option(page, 'inheritsAccess', everyone)).toContain('disabled')
    expect(text(page)).toContain('You cannot open this document to everyone inside')
    const refused = await submit(page, 'review-access', [['inheritsAccess', 'on']])
    expect(refused.html).not.toContain('value="access"')
    app.facts = { contexts: [inheriting(a, powers)] }
    const open = (await get(documentPage('doc', 'share'))).html
    expect(option(open, 'inheritsAccess', everyone)).toBe(`<option value="on">${everyone}`)
    const review = await submit(open, 'review-access', [['inheritsAccess', 'on']])
    expect(text(review.html)).toContain(`Access inside ${chosen} → ${everyone}`)
  })

  it('writes a change only against the groups that were reviewed, even one that names none', async () => {
    const { app, get, post, submit } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [inheriting(a, powers)] }
    const page = async () => (await get(documentPage('doc', 'share'))).html
    const off = async () => submit(await page(), 'review-access', [['inheritsAccess', 'off']])
    const inherits = () => db.prepare('SELECT inherits_access FROM artefacts').first('inherits_access')
    // A colleague changes groups through the same form.
    const change = async (access: 'reader' | 'remove') => {
      const edit = await post('/artefacts/doc/access', [
        ['action', 'review-groups'],
        ['artefactId', id],
        ['add', JSON.stringify('grp-partners')],
      ])
      const review = await submit(edit.html, 'review-access', [
        [grantField, grantValue('grp-partners', access)],
      ])
      await submit(review.html, 'access')
    }
    const review = await off()
    expect(text(review.html)).toContain('All groups kept')
    await change('remove')
    expect(await granted()).toEqual([])
    const refused = async () => {
      const late = await submit(review.html, 'access')
      expect(text((await get(late.location ?? '')).html)).toContain('Nothing was saved.')
      expect(await inherits()).toBe(1)
    }
    await refused()
    // The same grant given back is still another one.
    await change('reader')
    expect(await granted()).toEqual(['grp-partners reader'])
    await refused()
    await submit((await off()).html, 'access')
    expect(await inherits()).toBe(0)
  })

  it('writes a change only against the access inside that was reviewed', async () => {
    const { app, get, submit } = await browser()
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [inheriting(a, powers)] }
    const review = await submit((await get(documentPage('doc', 'share'))).html, 'review-access', [
      ['visibility', 'public'],
    ])
    await db.prepare('UPDATE artefacts SET inherits_access = 0').run()
    const before = await stored()
    const late = await submit(review.html, 'access')
    expect(text((await get(late.location ?? '')).html)).toContain('Nothing was saved.')
    expect(await stored()).toEqual(before)
  })

  it('writes a change only against the visibility that was reviewed', async () => {
    const { app, get, submit } = await browser()
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', visibility: 'public' })
    app.facts = { contexts: [inheriting(a, powers)] }
    const page = (await get(documentPage('doc'))).html
    const review = await submit(page, 'review-access', [
      ['visibility', 'private'],
      ['shareLink', 'create'],
    ])
    expect(text(review.html)).toContain('Visibility Public → Not public')
    // Someone else closes it before the confirmation, whose new link would now open it again.
    await db.prepare("UPDATE artefacts SET visibility = 'private'").run()
    const before = await stored()
    const late = await submit(review.html, 'access')
    expect(late.location).toMatch(/^\/view\/doc\?_forge_room=1&panel=share&flash-id=/)
    expect(text((await get(late.location ?? '')).html)).toContain(
      'Access changed since you last saw it. Nothing was saved.',
    )
    expect(await stored()).toEqual(before)
  })

  it('creates the one link of a review once, however often it is confirmed', async () => {
    const { app, get, submit } = await browser()
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [inheriting(a, powers)] }
    const count = () => db.prepare('SELECT count(*) AS links FROM share_links').first('links')
    const page = (await get(documentPage('doc'))).html
    const review = await submit(page, 'review-access', [['shareLink', 'create']])
    await Promise.all([1, 2, 3].map(() => submit(review.html, 'access')))
    expect(await count()).toBe(1)
    // Not even once that link is revoked.
    await db.prepare('UPDATE share_links SET revoked_at = 2').run()
    const late = await submit(review.html, 'access')
    expect(text((await get(late.location ?? '')).html)).toContain('Access changed since you last saw it.')
    expect(await count()).toBe(1)
  })

  it('confirms nothing once the links are not those of the review, even at the same count', async () => {
    const { app, get, submit } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', visibility: 'public' })
    app.facts = { contexts: [inheriting(a, powers)] }
    await seedLink(id)
    const close = async () =>
      submit((await get(documentPage('doc'))).html, 'review-access', [['visibility', 'private']])
    const review = await close()
    expect(text(review.html)).toContain('1 active link keeps working')
    expect(review.html).not.toContain('sealed')
    await db.prepare('UPDATE share_links SET revoked_at = 2').run()
    await seedLink(id)
    const before = await stored()
    const late = await submit(review.html, 'access')
    expect(text((await get(late.location ?? '')).html)).toContain('Nothing was saved.')
    expect(await stored()).toEqual(before)
    await submit((await close()).html, 'access')
    expect(await db.prepare('SELECT visibility FROM artefacts').first('visibility')).toBe('private')
  })

  it('describes groups in the context of the document the form names, whatever its slug names', async () => {
    const { app, post } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    const other = await delegatedDocument({ slug: 'other', context: b, owner: 'user-1' })
    app.facts = { contexts: [inheriting(a, powers), inheriting(b, powers)] }
    const name = (slug: string, target: string) =>
      db.prepare('UPDATE artefacts SET slug = ? WHERE id = ?').bind(slug, target)
    // The other document holds the slug when the request arrives, and gives it back meanwhile.
    app.looked = () => db.batch([name('other', other), name('doc', id)])
    const change: [string, string][] = [
      ['artefactId', id],
      ['visibility', ''],
      ['presentation', 'none'],
      [grantField, grantValue('grp-team', 'reader')],
    ]
    for (const [path, fields] of [
      ['/artefacts/doc/access', [['action', 'review-groups'], change[0]]],
      ['/artefacts/doc/access', [['action', 'review-access'], ...change]],
      ['/artefacts/doc', [['action', 'access'], ...change]],
    ] as [string, [string, string][]][]) {
      await db.batch([name('away', id), name('doc', other)])
      app.asked = []
      await post(path, fields)
      expect(app.asked).toEqual([a])
    }
  })

  it('reviews no change that the limits of the write refuse', async () => {
    const { app, get, post, submit } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [inheriting(a, powers)] }
    const edit = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
      ['add', '"grp-others"'],
    ])
    const editor = await submit(edit.html, 'review-access', [
      [grantField, grantValue('grp-others', 'editor')],
    ])
    expect([editor.status, editor.html]).toEqual([303, ''])
    expect(editor.location).toMatch(/^\/view\/doc\?_forge_room=1&panel=share&flash-id=/)
    for (let link = 0; link < 100; link++) await seedLink(id)
    const page = (await get(documentPage('doc'))).html
    const full = await submit(page, 'review-access', [['shareLink', 'create']])
    expect(text((await get(full.location ?? '')).html)).toContain('maximum number of active share links')
    expect(await granted()).toEqual([])
  })

  it('tells groups apart by affiliation, and an archived grant from access', async () => {
    const { app, post, submit, get } = await browser()
    directory['grp-partners'].archived = true
    directory['grp-hidden'].archived = true
    try {
      const reader = { ...team, access: 'reader' } as const
      const id = await delegatedDocument({
        slug: 'doc',
        context: a,
        owner: 'user-1',
        grants: [partners, hidden, reader],
      })
      app.facts = { contexts: [inheriting(a, powers)] }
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
      expect(effects).toContain('1 group kept · 1 archived, giving no access')
      // The stored grants do not say which group is archived, so the notice does not claim that one reads.
      const saved = await get((await submit(review.html, 'access')).location ?? '')
      expect(text(saved.html)).toContain(
        'Access saved. Access level: Internal. Still open outside through any client group still active.',
      )
      expect(saved.html.match(/id="access"/g)).toHaveLength(1)
      expect(saved.html).toContain('<section class="forge-panel-card forge-detail__access" id="access">')
    } finally {
      directory['grp-partners'].archived = undefined
      directory['grp-hidden'].archived = undefined
    }
  })

  it('searches for the document it started from, and shows nothing once its Manager rank is lost', async () => {
    const { app, get } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [inheriting(a, powers)] }
    const page = (await get(documentPage('doc'))).html
    const link = /href="(\/groups\?[^"]*)"/.exec(page)?.[1].replaceAll('&amp;', '&') ?? ''
    expect(link).toContain(id)
    const listing = (await get(link)).html
    expect(listing).toContain('grp-others')
    expect(listing).toContain(`<input type="hidden" name="artefactId" value="${id}"/>`)
    // Another document of the same Manager takes the slug.
    await db.prepare("UPDATE artefacts SET slug = 'moved'").run()
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const reused = await get(link)
    expect([reused.status, reused.html.includes('grp-')]).toEqual([409, false])
    app.during = () =>
      db
        .prepare('UPDATE artefacts SET owner_id = (SELECT id FROM members WHERE id <> owner_id LIMIT 1)')
        .run()
    await delegatedDocument({ slug: 'other', context: a, owner: 'user-9' })
    const lost = await get('/groups?artefact=doc')
    expect([lost.status, lost.html.includes('grp-')]).toEqual([404, false])
  })

  it.each([0, 100])('tells a former Manager who still reads nothing, at %i active links', async (links) => {
    const { app, get, post } = await browser()
    const id = await delegatedDocument({
      slug: 'doc',
      context: a,
      owner: 'user-1',
      grants: [partners],
    })
    for (let link = 0; link < links; link++) await seedLink(id)
    app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
    const see = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
    ])
    const presentation = /name="presentation" value="([^"]*)"/.exec(see.html)?.[1] ?? ''
    expect(presentation).not.toBe('')
    const own = () => owned('user-1')
    const before = await stored()
    app.during = () => owned('user-9')
    await delegatedActor('user-9')
    const change = (reference: string, token: string): [string, string][] => [
      ['artefactId', id],
      ['visibility', ''],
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

  describe.each([
    [99, 'no group', []],
    [100, 'no group', []],
    [99, 'a group', [partners]],
    [100, 'a group', [partners]],
  ])('with %i active links and %s', (links, _, grants) => {
    const access = '/artefacts/doc/access'
    const form: [string, string][] = [['visibility', '']]
    const linked: [string, string] = ['shareLink', 'create']
    const added: [string, string][] = [
      [grantField, grantValue('grp-others', 'reader')],
      ['presentation', 'none'],
    ]
    const requests: [string, string, [string, string][]][] = [
      ['seeing the groups', access, [['action', 'review-groups']]],
      ['reviewing nothing', access, [...form, ['action', 'review-access']]],
      ['reviewing a link', access, [...form, linked, ['action', 'review-access']]],
      ['reviewing a link and a group', access, [...form, linked, ...added, ['action', 'review-access']]],
      ['confirming a link and a group', '/artefacts/doc', [...form, linked, ...added, ['action', 'access']]],
    ]
    // At the limit, this one is refused by its batch.
    if (links === 100)
      requests.push(['confirming a link', '/artefacts/doc', [...form, linked, ['action', 'access']]])

    async function document() {
      const manage = await browser()
      const seed = { slug: 'doc', context: a, owner: 'user-1' } as const
      const id = await delegatedDocument({ ...seed, grants: [...grants] })
      for (let link = 0; link < links; link++) await seedLink(id)
      await delegatedActor('user-9')
      manage.app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
      return { ...manage, id, before: await stored() }
    }

    it.each(requests)('checks the rank last when %s', async (_, path, fields) => {
      const { post, target, id, before } = await document()
      const answers = await withdrawnAtEachRead(target, (through) =>
        post(path, [['artefactId', id], ...fields], through),
      )
      expect(answers.length).toBeGreaterThan(1)
      expect(answers.map(({ status, location }) => [status, location])).toEqual(
        answers.map(() => [404, null]),
      )
      expect(new Set(answers.map(({ html }) => text(html))).size).toBe(1)
      await owned('user-1')
      expect(await stored()).toEqual(before)
    })

    it('checks the rank last when searching', async () => {
      const { get, target } = await document()
      const searches = await withdrawnAtEachRead(target, (through) => get('/groups?artefact=doc', through))
      expect(searches.length).toBeGreaterThan(1)
      for (const { status, html } of searches) expect([status, html.includes('grp-')]).toEqual([403, false])
    })
  })

  it('says only that the application is unavailable when the rank is lost during an outage', async () => {
    const { app, post } = await browser()
    const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    await delegatedActor('user-9')
    app.facts = { contexts: [inheriting(a, powers)] }
    app.down = true
    app.during = () => owned('user-9')
    const { status, html } = await post('/artefacts/doc/access', [
      ['action', 'review-groups'],
      ['artefactId', id],
    ])
    expect([status, html.includes('grp-')]).toEqual([503, false])
  })

  // Manage answers any refusal about a document as not found.
  it('answers a refused identity alike, whatever became of the document meanwhile', async () => {
    const { app, post } = await browser()
    await delegatedActor('user-9')
    app.facts = { contexts: [inheriting(a, powers)] }
    app.mismatch = true
    const answers = new Set<string>()
    for (const during of [
      undefined,
      () => owned('user-9'),
      () => db.prepare('DELETE FROM artefacts').run(),
    ]) {
      await db.batch([db.prepare('DELETE FROM artefact_grants'), db.prepare('DELETE FROM artefacts')])
      const id = await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1' })
      app.during = during
      const { status, html } = await post('/artefacts/doc/access', [
        ['action', 'review-access'],
        ['artefactId', id],
        ['visibility', ''],
        ['presentation', 'none'],
        [grantField, grantValue('grp-others', 'reader')],
      ])
      expect([status, html.includes('grp-')]).toEqual([404, false])
      answers.add(text(html))
    }
    expect(answers.size).toBe(1)
  })
})

it('says what a restore brings back, and when a power is missing', async () => {
  const { app, get } = await browser()
  const administration = { global: true, scopes: [] }
  const admin = await delegatedActor('user-1', { administration })
  const id = await delegatedDocument({
    slug: 'gone',
    context: a,
    owner: 'user-9',
    grants: [partners],
  })
  await seedLink(id)
  await db
    .prepare(`INSERT INTO short_links (id, code, share_link_id, created_by, created_at, updated_by, updated_at)
      SELECT 'short-1', 'trail', id, created_by, 1, created_by, 1 FROM share_links`)
    .run()
  await deleteArtefact(runtime, admin, 'gone', id)
  app.facts = { administration, contexts: [inheriting(a, powers)] }
  const allowed = text((await get('/admin/deleted')).html)
  expect(allowed).toContain(
    'Restoring brings back: Access inherited from its context, Access of its active groups, Share links (1), Short links to them (1).',
  )
  expect(allowed).not.toContain('the restore will be refused')
  app.facts = {
    administration,
    contexts: [inheriting(a, { ...powers, open_anonymous: false }), inheriting(b, powers)],
  }
  const refused = (await get('/admin/deleted')).html
  expect(text(refused)).toContain(
    'You do not have the power to open all of this access in this context: the restore will be refused.',
  )
  expect(refused).not.toContain('grp-')
})

it('restores only the deletion that the page showed', async () => {
  const { app, get, submit } = await browser()
  const administration = { global: true, scopes: [] }
  const contexts = [inheriting(a, powers)]
  const admin = await delegatedActor('user-1', { administration, contexts })
  const id = await delegatedDocument({ slug: 'gone', context: a, owner: 'user-9' })
  app.facts = { administration, contexts }
  await deleteArtefact(runtime, admin, 'gone', id)
  await db.prepare('UPDATE artefacts SET deleted_at = deleted_at - 1000').run()
  const shown = (await get('/admin/deleted')).html
  await restoreDeletedArtefact(runtime, admin, 'gone', id)
  await seedLink(id)
  await deleteArtefact(runtime, admin, 'gone', id)
  const before = await stored()
  const late = await submit(shown, 'restore')
  expect(await stored()).toEqual(before)
  expect((await get(late.location ?? '')).html).toContain('role="alert"')
  const again = (await get('/admin/deleted')).html
  expect(text(again)).toContain('Share links (1)')
  expect((await submit(again, 'restore')).status).toBe(303)
  expect(await db.prepare('SELECT deleted_at FROM artefacts').first('deleted_at')).toBeNull()
})

// The page of the trash, `change` running right before each of its reads in turn, on a new document each time.
async function trashAtEachRead(
  { app, get, submit, target }: Awaited<ReturnType<typeof browser>>,
  seed: () => Promise<string>,
  change: (id: string) => Promise<unknown>,
  check: (html: string) => Promise<void>,
) {
  const administration = { global: true, scopes: [] }
  app.facts = { administration, contexts: [inheriting(a, { ...powers, open_identified: false })] }
  for (let at = 1; ; at++) {
    await db.batch(
      ['artefact_grants', 'share_links', 'artefacts'].map((table) =>
        db.prepare('DELETE FROM '.concat(table)),
      ),
    )
    const id = await seed()
    const { step, target: watched } = observed(target, () => change(id))
    step.at = at
    const { html } = await get('/admin/deleted', watched)
    if (step.seen < at) return at - 1
    await check(html)
    if (html.includes('value="restore"')) {
      const before = await stored()
      const shown = text(html).includes('Share links (1)')
      await submit(html, 'restore')
      if (!shown && (await db.prepare('SELECT count(*) AS links FROM share_links').first('links')))
        expect(await stored(), `read ${at}`).toEqual(before)
    }
  }
}
const seedDeleted = async () => {
  const id = await delegatedDocument({ slug: 'gone', context: a, owner: 'user-9' })
  await db
    .prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?')
    .bind(Date.now() - 1000, id)
    .run()
  return id
}

it('shows and restores one same deletion, whatever changes while the page is read', async () => {
  const manage = await browser()
  const again = async (id: string) => {
    await seedLink(id)
    await db.prepare('UPDATE artefacts SET deleted_at = deleted_at + 1').run()
  }
  expect(await trashAtEachRead(manage, seedDeleted, again, async () => {})).toBeGreaterThan(1)
  const live = (id: string) =>
    db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(id).run()
  const reads = trashAtEachRead(manage, seedDeleted, live, async (html) => {
    if (html.includes('value="restore"')) expect(html).toContain('name="deletedAt"')
  })
  expect(await reads).toBeGreaterThan(1)
})

it('gives one same warning whatever hidden group appears while the page is read', async () => {
  const manage = await browser()
  const pages = { internal: [] as string[], external: [] as string[] }
  for (const affiliation of ['internal', 'external'] as const) {
    const seed = async () => {
      await delegatedDocument({
        slug: 'other',
        context: a,
        owner: 'user-9',
        grants: [{ ...hidden, affiliation }],
      })
      return seedDeleted()
    }
    const appear = (id: string) =>
      db.batch([
        db.prepare('UPDATE artefact_grants SET artefact_id = ?').bind(id),
        db.prepare('UPDATE artefacts SET deleted_at = NULL WHERE id = ?').bind(id),
      ])
    await trashAtEachRead(manage, seed, appear, async (html) => {
      const page = text(html)
      pages[affiliation].push(page.slice(page.indexOf('Actions')))
    })
  }
  expect(pages.internal.length).toBeGreaterThan(1)
  expect(pages.external).toEqual(pages.internal)
})

it('predicts in the trash what the restore answers', async () => {
  const { app, get, submit } = await browser()
  const administration = { global: true, scopes: [] }
  const power = 'You do not have the power to open all'
  for (const [seed, held, warning] of [
    [{}, { ...powers, target_internal: false }, power],
    [{ visibility: 'public' }, { ...powers, open_anonymous: false }, power],
    [{ context: null }, powers, 'has no context'],
    [{ visibility: 'public' }, powers, null],
  ] as const) {
    await db.prepare('DELETE FROM artefacts').run()
    await delegatedDocument({ slug: 'gone', context: a, owner: 'user-9', ...seed })
    await db.prepare('UPDATE artefacts SET deleted_at = ?').bind(Date.now()).run()
    app.facts = { administration, contexts: [inheriting(a, held)] }
    const { html } = await get('/admin/deleted')
    for (const reason of [power, 'has no context'])
      expect(text(html).includes(reason), reason).toBe(reason === warning)
    expect((await submit(html, 'restore')).status).toBe(warning ? 403 : 303)
  }
})

it('requires the current deletion date from a form, and compares any date in the core', async () => {
  const { app, post } = await browser()
  const administration = { global: true, scopes: [] }
  const contexts = [inheriting(a, powers)]
  const admin = await delegatedActor('user-1', { administration, contexts })
  app.facts = { administration, contexts }
  const id = await delegatedDocument({ slug: 'gone', context: a, owner: 'user-9' })
  const current = Date.now()
  const trash = () => db.prepare('UPDATE artefacts SET deleted_at = ?').bind(current).run()
  const restore = (...date: [string, string][]) =>
    post('/admin/deleted', [['action', 'restore'], ['slug', 'gone'], ['artefactId', id], ...date])
  await trash()
  const before = await stored()
  expect((await restore()).status).toBe(400)
  expect((await restore(['deletedAt', String(current - 1)])).status).toBe(303)
  await expect(restoreDeletedArtefact(runtime, admin, 'gone', id, null, current - 1)).rejects.toMatchObject({
    code: 'conflict',
  })
  expect(await stored()).toEqual(before)
  expect((await restore(['deletedAt', String(current)])).status).toBe(303)
  expect(await deletion(id)).toBeNull()
  for (const date of [current, undefined]) {
    await trash()
    await restoreDeletedArtefact(runtime, admin, 'gone', id, null, date)
    expect(await deletion(id)).toBeNull()
  }
})

it('never tells in the trash whether a group is external', async () => {
  const { app, get } = await browser()
  const administration = { global: true, scopes: [] }
  const admin = await delegatedActor('user-1', { administration })
  app.facts = { administration, contexts: [inheriting(a, { ...powers, open_identified: false })] }
  const pages = new Set<string>()
  for (const affiliation of ['internal', 'external'] as const) {
    const id = await delegatedDocument({
      slug: 'gone',
      context: a,
      owner: 'user-9',
      grants: [{ ...hidden, affiliation }],
    })
    await deleteArtefact(runtime, admin, 'gone', id)
    const page = text((await get('/admin/deleted')).html)
    expect(page).toContain('if one of its groups is external and active, the restore will be refused')
    expect(page).not.toContain('You do not have the power to open all')
    pages.add(page.slice(page.indexOf('Restoring brings back')))
    await db.batch([db.prepare('DELETE FROM artefact_grants'), db.prepare('DELETE FROM artefacts')])
  }
  expect(pages.size).toBe(1)
})

async function connection() {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'user-1')
  return (await tokens(await (await authorize(send, person, false)).exchange())).access_token
}

it('announces in MCP the rules that the core applies', async () => {
  const { app, target } = installed()
  app.facts = { contexts: [inheriting(a)] }
  const response = await mcp(await token('user-1'), 'tools', {}, 'tools/list', target)
  const { result } = await response.json<{
    result: { tools: { name: string; description: string; inputSchema: object }[] }
  }>()
  const tools = new Map(result.tools.map((entry) => [entry.name, entry]))
  expect(tools.get('list_groups')?.inputSchema).toMatchObject({ required: ['slug'] })
  expect(tools.get('set_audience')?.description).toContain('a new internal group needs none')
  for (const name of ['set_visibility', 'create_share_link', 'create_short_link', 'update_short_link'])
    expect(tools.get(name)?.description).toContain('sharing.openings.anonymous')
  for (const name of ['set_visibility', 'create_share_link'])
    expect(tools.get(name)?.description).toContain('ceiling_route for a service')
  expect(tools.get('set_visibility')?.description).toContain('Keeping it public')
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
    const seed = { slug: 'doc', context: a, owner: 'user-1' } as const
    const id = await delegatedDocument({ ...seed, grants: [partners] })
    for (let link = 0; link < links; link++) await seedLink(id)
    await delegatedActor('user-9')
    app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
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

  it('gives the same facts, choices and refusals as Manage', async () => {
    const bearer = await connect()
    const { app, exchanges, target } = installed()
    const call = async (name: string, args: object) =>
      toolResult(await mcp(bearer, name, args, 'tools/call', target))
    await delegatedDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [hidden] })
    await delegatedDocument({ slug: 'theirs', context: a, owner: 'user-9' })
    app.facts = { contexts: [inheriting(a, { target_internal: true }), inheriting(b, powers)] }
    expect((await call('get_artefact', { slug: 'doc' })).value).toMatchObject({
      inheritsAccess: true,
      sharing: {
        attachment: 'attached',
        context: { ref: a, kind: 'unit' },
        inheritedRank: 'none',
        openings: { internal: true, identified: false, anonymous: false },
      },
    })
    // A reader who is not attached to the context sees the choice, and nothing about the context or the groups.
    const closed = { slug: 'closed', context: b, owner: 'user-9', inheritsAccess: false } as const
    await delegatedDocument({ ...closed, visibility: 'public', grants: [hidden] })
    app.facts = { contexts: [inheriting(a, { target_internal: true })] }
    const seen = (await call('get_artefact', { slug: 'closed' })).value
    expect(seen).toMatchObject({ access: 'reader', inheritsAccess: false })
    expect(seen).not.toHaveProperty('sharing')
    expect(JSON.stringify(seen)).not.toMatch(/grp-|ctx-|hasGroups/)
    app.facts = { contexts: [inheriting(a, { target_internal: true }), inheriting(b, powers)] }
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

    // Someone who only reads the document searches nothing, and the application is not asked.
    app.facts = { contexts: [inheriting(a, { ...powers, inherited_rank: 'reader' })] }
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
    // Without a rank, ownership is all that shows the document, and it goes during the call.
    app.facts = { contexts: [inheriting(a, powers)] }
    app.during = () =>
      db
        .prepare("UPDATE artefacts SET owner_id = (SELECT owner_id FROM artefacts WHERE slug = 'theirs')")
        .run()
    expect(await list('doc')).toEqual({ error: 'not_found', message: expect.any(String) })
  })
})
