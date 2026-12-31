import { describe, expect, it } from 'vitest'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db, localMember, unit } from './actor-projection-helpers'
import { delegatedDirectory } from './delegated-directory'
import { delegatedDocument } from './delegated-documents'
import {
  application,
  audits,
  type Call,
  type DirectoryEntry,
  directory,
  groupQueries,
  instance,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { documentPage, location, manage, setupStorage } from './http'

// Rules of the delegated Manage pages and tools that no contract example plays.
setupStorage()
setupDelegatedOperations()

const entries: Record<string, DirectoryEntry> = {
  'grp-team': { label: 'Team label' },
  'grp-design': { label: 'Design label' },
  'grp-board': {},
  'grp-old': { active: false },
}
// Manages only through the visible team grant.
const manager = { groups: ['grp-team'] }
const granted = (reference: string, access: 'reader' | 'editor' | 'manager') => ({
  reference,
  affiliation: 'internal' as const,
  access,
})
const team = granted('grp-team', 'manager')

// A document with a visible Reader grant beside the team's, and two hidden grants.
async function shared() {
  application.answer = directory(manager, entries)
  return delegatedDocument({
    slug: 'doc',
    context: unit,
    at: instance,
    owner: 'user-owner',
    grants: [
      team,
      granted('grp-design', 'reader'),
      granted('grp-board', 'editor'),
      granted('grp-old', 'reader'),
    ],
  })
}

async function stored(id: string) {
  const { results } = await db
    .prepare(`SELECT delegated_group || ':' || access AS entry FROM artefact_grants WHERE artefact_id = ?
      ORDER BY delegated_group`)
    .bind(id)
    .all<{ entry: string }>()
  const visibility = await db
    .prepare('SELECT visibility FROM artefacts WHERE id = ?')
    .bind(id)
    .first<string>('visibility')
  return { visibility, grants: results.map(({ entry }) => entry) }
}
const changes = async (id: string) =>
  (
    await db
      .prepare(`SELECT action FROM audit_log WHERE artefact_id = ?
        AND action IN ('artefact.audience', 'artefact.visibility') ORDER BY rowid`)
      .bind(id)
      .all<{ action: string }>()
  ).results.map(({ action }) => action)

const decode = (value: string) =>
  value.replace(/&(quot|amp|#39|lt|gt);/g, (_, name: string) => {
    const characters: Record<string, string> = { quot: '"', amp: '&', '#39': "'", lt: '<', gt: '>' }
    return characters[name]
  })
const attribute = (tag: string, name: string) => {
  const value = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
  return value === undefined ? undefined : decode(value)
}
// The fields of the form that carries `action`, as a browser submits them untouched.
function form(html: string, action: string) {
  const found = html.match(/<form[^>]*>[\s\S]*?<\/form>/g)?.find((text) => text.includes(`value="${action}"`))
  if (!found) throw new Error(`No form for ${action}`)
  const fields = new URLSearchParams({ action })
  for (const [tag] of found.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = attribute(tag, 'name') ?? ''
    if (name !== 'action') fields.append(name, attribute(tag, 'value') ?? '')
  }
  for (const [select] of found.matchAll(/<select[\s\S]*?<\/select>/g)) {
    const options = [...select.matchAll(/<option[^>]*>/g)].map(([tag]) => tag)
    const chosen = options.find((tag) => /\sselected\b/.test(tag)) ?? options[0]
    fields.append(attribute(select, 'name') ?? '', attribute(chosen, 'value') ?? '')
  }
  return fields
}
// Replaces the choice of one group among the submitted rows; an added group's row starts empty.
function choose(fields: URLSearchParams, reference: string, access: 'reader' | 'remove') {
  const rows = fields.getAll(grantField)
  const shown = rows.findIndex((row) => row !== '' && JSON.parse(row)[0] === reference)
  const at = shown < 0 ? rows.indexOf('') : shown
  if (at < 0) throw new Error(`No row for ${reference}`)
  rows[at] = grantValue(reference, access)
  fields.delete(grantField)
  for (const row of rows) fields.append(grantField, row)
}

type Session = { cookie: string }
const open = async (session: Session, path = documentPage('doc')) => (await visit(session, path)).text()
// The steps before a write post to the access page; the confirmation, to the document.
function submit(session: Session, fields: URLSearchParams, target = runtime) {
  const path = fields.get('action') === 'access' ? '/artefacts/doc' : '/artefacts/doc/access'
  const headers = { 'content-type': 'application/x-www-form-urlencoded', origin: manage }
  return visit(session, path, { method: 'POST', headers, body: fields.toString() }, target)
}
// The editor of the current groups, as the step from the document's page shows it.
async function editor(session: Session, id: string, add?: string) {
  const fields = new URLSearchParams({ action: 'review-groups', artefactId: id })
  if (add) fields.set('add', JSON.stringify(add))
  const response = await submit(session, fields)
  expect(response.status).toBe(200)
  return response.text()
}
// The confirmation that the review of `fields` offers.
async function reviewed(session: Session, fields: URLSearchParams) {
  const response = await submit(session, fields)
  expect(response.status).toBe(200)
  return form(await response.text(), 'access')
}
const shownNext = async (session: Session, response: Response) => {
  const { pathname, search } = location(response)
  const next = await visit(session, pathname + search, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
  return { pathname, html: await next.text() }
}

describe('the delegated access form', () => {
  it('saves a document at the 50-grant cap with the longest encoded references', async () => {
    const long = Array.from({ length: 49 }, (_, at) => `${'界'.repeat(254)}${at + 10}`)
    application.answer = directory(manager, {
      ...entries,
      ...Object.fromEntries(long.map((ref, at) => [ref, { label: `Label ${at}` }])),
    })
    const id = await delegatedDocument({
      slug: 'doc',
      context: unit,
      at: instance,
      owner: 'user-owner',
      grants: [team, ...long.map((ref) => granted(ref, 'reader'))],
    })
    const session = await signedIn('ada', 'user-ada')
    const fields = form(await editor(session, id, 'grp-design'), 'review-access')
    choose(fields, 'grp-design', 'reader')
    choose(fields, long[0], 'remove')
    expect(fields.toString().length).toBeGreaterThan(100_000)
    const confirmation = await reviewed(session, fields)
    expect(confirmation.toString().length).toBeGreaterThan(100_000)
    expect((await submit(session, confirmation)).status).toBe(303)
    const { grants } = await stored(id)
    expect(grants).toHaveLength(50)
    expect(grants).toContain('grp-design:reader')
    expect(grants).not.toContain(`${long[0]}:reader`)
  })

  it('removes hidden grants only with the checked confirmation', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const html = await editor(session, id)
    expect(html).toContain('Remove all 2 groups I cannot see')
    expect(html).not.toMatch(/grp-board|grp-old/)
    const before = await stored(id)
    const unchecked = form(html, 'review-access')
    choose(unchecked, 'grp-design', 'remove')
    expect((await submit(session, await reviewed(session, unchecked))).status).toBe(303)
    expect((await stored(id)).grants).toEqual(before.grants.filter((entry) => entry !== 'grp-design:reader'))

    const checked = form(await editor(session, id), 'review-access')
    checked.set('removeHidden', 'all')
    expect((await submit(session, await reviewed(session, checked))).status).toBe(303)
    expect((await stored(id)).grants).toEqual(['grp-team:manager'])
  })

  it('removes no grant whose row is missing or repeated, and takes no standalone form', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const presentation = form(await editor(session, id), 'review-access').get('presentation') as string
    const before = await stored(id)
    // The creation's own entry.
    const recorded = await changes(id)
    const kept = grantValue('grp-team', 'manager')
    for (const rows of [[], [kept], [kept, grantValue('grp-team', 'remove')], [kept, kept]]) {
      const lossy = new URLSearchParams({
        action: 'access',
        artefactId: id,
        presentation,
        visibility: '',
      })
      for (const row of rows) lossy.append(grantField, row)
      const next = await shownNext(session, await submit(session, lossy))
      // No row names no group: the change is empty, and every grant stays.
      expect(next.html).toContain(rows.length ? 'invalid values' : 'Nothing changed. Access level: ')
      expect(await stored(id)).toEqual(before)
    }
    expect(await changes(id)).toEqual(recorded)
    application.calls = []
    const standalone = new URLSearchParams({
      action: 'access',
      visibility: 'public',
      internalAccess: 'none',
      groups: '',
      grantSnapshot: '00',
      artefactId: id,
    })
    expect((await submit(session, standalone)).status).toBe(400)
    expect(application.calls).toEqual([])
    expect(await stored(id)).toEqual(before)
  })

  it('neither retries nor reports an uncertain write', async () => {
    const id = await shared()
    const recorded = await changes(id)
    const session = await signedIn('ada', 'user-ada')
    const fields = form(await open(session), 'review-access')
    fields.set('visibility', 'public')
    const confirmation = await reviewed(session, fields)
    // The write commits, but its acknowledgement is lost.
    let writes = 0
    const lossy = new Proxy(db, {
      get(target, name) {
        if (name === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements)
            if ((await stored(id)).visibility !== 'public') return results
            writes += 1
            throw new Error('Network connection lost')
          }
        const value = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    application.calls = []
    const response = await submit(session, confirmation, {
      ...runtime,
      env: { ...runtime.env, DB: lossy },
    })
    // The page claims neither success nor refusal, and asks for no automatic retry.
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBeNull()
    expect(await response.text()).not.toContain('Access saved.')
    expect(writes).toBe(1)
    expect(lookups()).toHaveLength(1)
    expect((await audits()).at(-1)?.detail).toMatchObject({ outcome: 'failed' })
    // Confirming again by hand writes nothing more.
    expect((await submit(session, confirmation)).status).toBeLessThan(500)
    expect(await changes(id)).toEqual([...recorded, 'artefact.visibility'])
  })
})

describe('removing one’s own last grant', () => {
  const hidden = ['grp-board:editor', 'grp-old:reader']

  it('lands in the catalogue with the notice, then answers from the next lookup', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const fields = form(await editor(session, id), 'review-access')
    choose(fields, 'grp-team', 'remove')
    choose(fields, 'grp-design', 'remove')
    const confirmation = await reviewed(session, fields)
    application.calls = []
    const next = await shownNext(session, await submit(session, confirmation))
    expect(next.pathname).toBe('/artefacts')
    expect(next.html).toContain('Access saved. You no longer have access to this document.')
    expect(next.html).not.toContain('/artefacts/doc')
    // One lookup for the save and one for the next page; none to choose where to land.
    expect(lookups()).toHaveLength(2)
    expect((await visit(session, documentPage('doc'))).status).toBe(404)
    expect((await stored(id)).grants).toEqual(hidden)
  })

  it('reports the change as done over MCP, then answers not found', async () => {
    const id = await shared()
    const bearer = await token('user-1')
    const call = async (name: string, args: object) => toolResult(await mcp(bearer, name, args))
    const change = { slug: 'doc', groups: [] }
    const { presentation } = (await call('set_audience', change)).value.audience
    const saved = await call('set_audience', { ...change, presentation })
    expect(saved.isError).toBe(false)
    expect((await stored(id)).grants).toEqual(hidden)
    expect(await call('get_artefact', { slug: 'doc' })).toMatchObject({
      isError: true,
      value: { error: 'not_found' },
    })
  })
})

it('follows the application’s opaque group cursor, whatever its length', async () => {
  const id = await shared()
  const session = await signedIn('ada', 'user-ada')
  const cursor = 'c'.repeat(5000)
  application.answer = (current: Call) => {
    const answer = directory(manager, entries)(current)
    if (answer !== 'fail' && current.body.search && !current.body.search.cursor)
      Object.assign(answer.body as object, { next_cursor: cursor })
    return answer
  }
  const first = await open(session, `/groups?artefact=doc&artefactId=${id}`)
  const next = decode(/href="(\/groups\?[^"]*cursor=c+[^"]*)"/.exec(first)?.[1] ?? '')
  expect((await visit(session, next)).status).toBe(200)
  expect(groupQueries().at(-1)?.body.search?.cursor).toBe(cursor)
})

describe('delegated ownership transfer', () => {
  const people = {
    owner: { label: 'Owner', contexts: [unit] },
    admin: { label: 'Admin', contexts: [unit], admin: true },
    'person\n1': { label: 'Person first', contexts: [unit] },
    'person\r\n1': { label: 'Person second', contexts: [unit] },
  }
  const ownerOf = (id: string) =>
    db
      .prepare(`SELECT coalesce(m.delegated_subject, m.id) AS owner FROM artefacts a
        JOIN members m ON m.id = a.owner_id WHERE a.id = ?`)
      .bind(id)
      .first<string>('owner')
  async function installed() {
    const { target, sent } = delegatedDirectory({ people })
    const session = (subject: string) => signedIn(`local-${subject}`, subject)
    const get = async (who: Session, path: string) => (await visit(who, path, {}, target)).text()
    const post = (who: Session, path: string, body: Record<string, string> | URLSearchParams) =>
      visit(
        who,
        path,
        { method: 'POST', headers: { origin: manage }, body: new URLSearchParams(body) },
        target,
      )
    return { sent, session, get, post }
  }

  it('transfers to the person selected, whatever line breaks a browser rewrites in the form', async () => {
    const id = await delegatedDocument({ slug: 'doc', context: unit, owner: 'owner' })
    const { session, get, post } = await installed()
    const owner = await session('owner')
    const page = await get(owner, '/artefacts/doc/owner?query=Person+first')
    const fields = form(page, 'transfer')
    const [, value] = /name="recipient" value="([^"]*)"/.exec(page) ?? []
    fields.set('recipient', decode(value).replace(/\r?\n/g, '\r\n'))
    expect((await post(owner, '/artefacts/doc/owner', fields)).status).toBe(303)
    expect(await ownerOf(id)).toBe('person\n1')
  })

  it('refuses the current owner and a standalone form, asking about nobody', async () => {
    const id = await delegatedDocument({ slug: 'doc', context: unit, owner: 'owner' })
    const { sent, session, get, post } = await installed()
    const owner = await session('owner')
    const fields = form(await get(owner, '/artefacts/doc/owner?query=Person'), 'transfer')
    fields.set('recipient', JSON.stringify('owner'))
    sent.length = 0
    expect((await post(owner, '/artefacts/doc/owner', fields)).status).toBe(303)
    expect(sent.filter(({ path }) => path.endsWith('/subjects'))).toEqual([])
    sent.length = 0
    const saved = { action: 'transfer', artefactId: id, expectedOwnerId: id, newOwnerId: id }
    expect((await post(owner, '/artefacts/doc', saved)).status).toBe(400)
    expect(sent).toEqual([])
    expect(await ownerOf(id)).toBe('owner')
  })

  it('transfers a document that a local member still owns from before', async () => {
    await localMember('legacy')
    const id = await delegatedDocument({ slug: 'doc', context: unit, owner: 'owner' })
    await db.prepare("UPDATE artefacts SET owner_id = 'legacy' WHERE id = ?").bind(id).run()
    const { session, get, post } = await installed()
    const admin = await session('admin')
    const fields = form(await get(admin, '/artefacts/doc/owner?query=Person+first'), 'transfer')
    fields.set('recipient', JSON.stringify('person\n1'))
    expect((await post(admin, '/artefacts/doc/owner', fields)).status).toBe(303)
    expect(await ownerOf(id)).toBe('person\n1')
  })
})
