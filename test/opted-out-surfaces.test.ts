import { beforeEach, expect, it } from 'vitest'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import { createOwnToken } from '../src/core/own-tokens'
import { roomSessionMarker } from '../src/reading-room/room-marker'
import { allPowers, db, inheriting } from './actor-projection-helpers'
import { type Facts, instance, replying, type Sent } from './delegated-examples-harness'
import { setupDelegatedOperations, signedIn } from './delegated-operation-harness'
import {
  Browser,
  formValue,
  jsonHeaders,
  manage,
  navigation,
  read,
  setupStorage,
  runtime as worker,
} from './http'

// Who reaches one document through each surface of the whole Worker, before and after its owner turns the
// access of its context off (#416). `delegated-rank-sources.test.ts` holds the rank behind these answers,
// `delegated-inherited-access.test.ts` who may make the choice.
setupStorage()
setupDelegatedOperations()

const unit = 'ctx-unit-a'
const slug = 'quarterly-plan'
const text = 'Synthetic plan'
const people = {
  owner: { contexts: [inheriting(unit, allPowers)] },
  admin: { administration: { global: true, scopes: [] } },
  team: { groups: ['grp-team'] },
  partner: { affiliation: 'external', groups: ['grp-partners'] },
  // The highest rank a context gives, and nothing else.
  colleague: { contexts: [inheriting(unit, { inherited_rank: 'manager' })] },
} satisfies Record<string, Partial<Facts>>
type Name = keyof typeof people
const names = Object.keys(people) as Name[]

const subjectOf = ({ actor }: Sent['body']) =>
  actor.kind === 'agent' ? actor.represents.subject : actor.subject
const { target } = replying(({ body }: Sent) => ({
  body: {
    ...body,
    facts: {
      status: 'active',
      affiliation: 'internal',
      administration: { global: false, scopes: [] },
      groups: [],
      contexts: [],
      ...people[subjectOf(body) as Name],
    },
  },
}))
const send = worker({
  ...target.env,
  PUBLIC_INDEX: 'true',
  CATALOGUE_FACETS: JSON.stringify([
    { prefix: 'client-', label: { en: 'Clients', fr: 'Clients' }, folders: true },
  ]),
})

// One person with a browser on both origins and an assistant, kept from one operation to the next.
type Answer = Record<string, string | undefined> & { artefacts: unknown[] }
type Person = {
  visit: (path: string, init?: RequestInit) => Promise<Response>
  page: (path: string) => Promise<string>
  call: (tool: string, args?: object) => Promise<Answer>
  open: (path: string) => Promise<number>
}
async function person(name: Name): Promise<Person> {
  const id = crypto.randomUUID()
  const session = await signedIn(id, name)
  await db
    .prepare("UPDATE members SET status = 'active', affiliation = 'internal' WHERE id = ?")
    .bind(id)
    .run()
  const bearer = await createOwnToken(db, { id, generation: 1 }, 'Assistant', Date.now())
  const visit = (path: string, init: RequestInit = {}) =>
    send(path, {
      redirect: 'manual',
      ...init,
      headers: { ...navigation, ...session, ...(init.method && { origin: manage }), ...init.headers },
    })
  const page = async (path: string) => {
    const response = await visit(path)
    expect([path, response.status]).toEqual([path, 200])
    return response.text()
  }
  const call = async (tool: string, args: object = {}) => {
    const response = await send('/mcp', {
      method: 'POST',
      headers: {
        ...jsonHeaders,
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-03-26',
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool, arguments: args },
      }),
    })
    const { result } = await response.json<{ result: { content: { text: string }[] } }>()
    return JSON.parse(result.content[0].text)
  }
  const reader = new Browser((path, init) => send(path, { redirect: 'manual', ...init }))
  // The status of a page or file of the read origin, signing in there the first time.
  const open = async (path: string) => {
    let url = new URL(path, read)
    for (let step = 0; step < 6; step++) {
      const response = await reader.request(url, { headers: navigation })
      if (response.status !== 302) return response.status
      url = new URL(response.headers.get('location') ?? '', url)
      if (url.origin !== manage) continue
      const form = await (await visit(url.href)).text()
      const fields = ['code', 'state', 'nonce', 'return'].map((field) => [field, formValue(form, field)])
      await reader.post(`${read}/_forge/session`, Object.fromEntries(fields), read)
      url = new URL(path, read)
    }
    throw new Error(`Too many redirects for ${path}`)
  }
  return { visit, page, call, open }
}

const comment = (action: object) => ({
  method: 'POST',
  headers: jsonHeaders,
  body: JSON.stringify(action),
})
const lists = (html: string) => html.includes(`href="/view/${slug}`)

// Every way to reach the document. Each answers what the person gets, or `null` for nothing at all: never an
// error of another kind, which would fail the comparison.
type Surface = (person: Person, id: string) => Promise<unknown>
const yes = (found: boolean) => (found ? 'yes' : null)
const status = (code: number) => (code === 404 ? null : code)
const tool = (value: Answer, shown: unknown) => (value.error === 'not_found' ? null : (value.error ?? shown))
const surfaces: Record<string, Surface> = {
  catalogue: async ({ page }) => yes(lists(await page('/artefacts'))),
  search: async ({ page }) => yes(lists(await page('/artefacts?q=quarterly'))),
  'folder and its count': async ({ page }) => {
    const html = await page('/artefacts')
    // The name of a folder comes from documents, so a hidden one must not show its name either.
    expect(html.includes('client-acme')).toBe(/forge-folder__count">1 document</.test(html))
    return yes(html.includes('client-acme'))
  },
  cover: async ({ page, visit }) => {
    const src = /src="(\/_forge\/preview\/[^"]+)"/.exec(await page('/artefacts?q=quarterly'))?.[1]
    if (!src) return null
    const headers = {
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Dest': 'image',
      'Sec-Fetch-Mode': 'no-cors',
    }
    return status((await visit(src.replaceAll('&amp;', '&'), { headers })).status)
  },
  'cover by address': async ({ visit }) => {
    const headers = {
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Dest': 'image',
      'Sec-Fetch-Mode': 'no-cors',
    }
    return status((await visit(`/_forge/preview/${slug}`, { headers })).status)
  },
  'canonical address': async ({ open }) => status(await open(`/a/${slug}/`)),
  file: async ({ open }) => status(await open(`/a/${slug}/data.txt`)),
  'reading room': async ({ visit }) =>
    status((await visit(`/view/${slug}?${roomSessionMarker}=1&panel=details`)).status),
  comments: async ({ visit }) => status((await visit(`/view/${slug}/comments`)).status),
  notes: async ({ visit }) => status((await visit(`/view/${slug}/notes?revision=1`)).status),
  'new comment': async ({ visit }) =>
    status(
      (await visit(`/view/${slug}/comments`, comment({ action: 'add', body: 'More', scope: 'shared' })))
        .status,
    ),
  'save as favourite': async ({ visit }, id) =>
    status((await visit('/artefacts', { method: 'POST', body: new URLSearchParams({ save: id }) })).status),
  favourites: async ({ page }) => yes(lists(await page('/artefacts?favourites=1'))),
  'MCP list': async ({ call }) => yes((await call('list_artefacts')).artefacts.length === 1),
  'MCP search': async ({ call }) =>
    yes((await call('list_artefacts', { query: 'quarterly' })).artefacts.length === 1),
  'MCP document': async ({ call }) => {
    const value = await call('get_artefact', { slug })
    return tool(value, value.access)
  },
  'MCP file': async ({ call }) => {
    const value = await call('read_file', { slug, path: 'data.txt' })
    return tool(value, value.text)
  },
  'MCP history': async ({ call }) => {
    const value = await call('list_revisions', { slug })
    return tool(value, 'yes')
  },
  'MCP comments': async ({ call }) => {
    const value = await call('list_comments', { slug })
    return tool(value, 'yes')
  },
  'MCP new comment': async ({ call }) => {
    const value = await call('add_comment', { slug, body: 'More', scope: 'shared' })
    return tool(value, 'yes')
  },
}

// What each person gets while the context gives its ranks: owner, administrator, internal group, external
// group, colleague. Off, the first four columns stay and the last one is empty.
const same = (value: unknown) => [value, value, value, value, value]
const inherited: Record<string, unknown[]> = {
  catalogue: same('yes'),
  search: same('yes'),
  'folder and its count': same('yes'),
  cover: same(200),
  // Delegated, only the page that shows a cover gives its address.
  'cover by address': same(null),
  'canonical address': same(200),
  file: same(200),
  'reading room': same(200),
  comments: same(200),
  // Speaker notes are never for someone outside.
  notes: [200, 200, 200, null, 200],
  'new comment': same(200),
  'save as favourite': same(303),
  favourites: same('yes'),
  'MCP list': same('yes'),
  'MCP search': same('yes'),
  'MCP document': ['manager', 'manager', 'reader', 'reader', 'manager'],
  'MCP file': same(text),
  'MCP history': same('yes'),
  'MCP comments': same('yes'),
  'MCP new comment': same('yes'),
}
const optedOut = Object.fromEntries(
  Object.entries(inherited).map(([surface, row]) => [surface, [...row.slice(0, 4), null]]),
)

let all: Record<Name, Person>
let id: string
async function reached() {
  const table: Record<string, unknown[]> = {}
  for (const [surface, probe] of Object.entries(surfaces)) {
    table[surface] = []
    for (const name of names) table[surface].push(await probe(all[name], id))
  }
  return table
}

beforeEach(async () => {
  const created = [] as [Name, Person][]
  for (const name of names) created.push([name, await person(name)])
  all = Object.fromEntries(created) as Record<Name, Person>
  const published = await all.owner.call('publish', {
    slug,
    context: unit,
    tags: ['client-acme'],
    files: [
      { path: 'index.html', content: `<title>Quarterly plan</title><p>${text}</p>` },
      { path: 'data.txt', content: text },
    ],
  })
  expect(published).toMatchObject({ revision: 1 })
  const row = await db.prepare('SELECT id, owner_id FROM artefacts').first<{ id: string; owner_id: string }>()
  if (!row) throw new Error('Expected a document')
  id = row.id
  const grants = prepareDelegatedGrants([
    { reference: 'grp-team', affiliation: 'internal', access: 'reader' },
    { reference: 'grp-partners', affiliation: 'external', access: 'reader' },
  ])
  await db.batch([
    upsertDelegatedGrants(db, { id, actorId: row.owner_id, now: 1 }, instance, grants),
    db
      .prepare(`INSERT INTO generated_covers (artefact_id, revision, retry_at, jpeg) VALUES (?, 1, NULL, ?)
        ON CONFLICT (artefact_id) DO UPDATE SET retry_at = NULL, jpeg = excluded.jpeg`)
      .bind(id, new Uint8Array([0xff, 0xd8, 0xff, 0x00, 5])),
  ])
})

it('is closed on every surface to who only had the access of the context, and to nobody else', async () => {
  // Everyone stars and comments on the document, then reads all of it: each probe can find it.
  expect(await reached()).toEqual(inherited)
  const mine = await all.colleague.call('add_comment', { slug, body: 'Mine' })
  expect(mine).toHaveProperty('id')

  expect(await all.owner.call('set_audience', { slug, inheritsAccess: false })).toMatchObject({
    inheritsAccess: false,
    remaining: ['groups'],
  })
  // The next operation of the same sessions, favourite and comments included.
  expect(await reached()).toEqual(optedOut)
  // What they wrote gives nothing back: neither the thread nor the right to change it.
  const { visit, call } = all.colleague
  for (const action of [
    { action: 'reply', id: mine.id, body: 'Again' },
    { action: 'edit', id: mine.id, body: 'Changed' },
    { action: 'delete', id: mine.id },
  ])
    expect((await visit(`/view/${slug}/comments`, comment(action))).status, action.action).toBe(404)
  for (const [name, args] of [
    ['reply_comment', { id: mine.id, body: 'Again' }],
    ['edit_comment', { id: mine.id, body: 'Changed' }],
    ['delete_comment', { id: mine.id }],
  ] as const)
    expect((await call(name, { slug, ...args })).error, name).toBe('not_found')

  // Archived, it moves to its own list for the same people.
  await all.owner.call('set_artefact_archived', { slug, archived: true })
  const archived: unknown[] = []
  for (const name of names) archived.push(yes(lists(await all[name].page('/artefacts?archived=1'))))
  expect(archived).toEqual(['yes', 'yes', 'yes', 'yes', null])
}, 60_000)

it('stays open by its public address and share link until each one is removed', async () => {
  const { owner, colleague } = all
  const visitor = async (url: string) => (await send(url, { redirect: 'manual', headers: navigation })).status
  const canonical = `${read}/a/${slug}/`
  const gallery = async () =>
    (await (await send(`${read}/?q=quarterly`, { headers: navigation })).text()).includes(slug)
  const linked = await owner.call('create_share_link', { slug, label: 'Synthetic' })
  const opened = { slug, inheritsAccess: false, visibility: 'public' }
  expect(await owner.call('set_audience', opened)).toMatchObject({
    remaining: ['public', 'groups', 'share_links'],
  })

  const rank = async () => (await colleague.call('get_artefact', { slug })).access ?? null
  // Public, it is read by all, and the rank of the context still counts for nothing.
  expect([await visitor(canonical), await gallery(), await rank()]).toEqual([200, true, 'reader'])
  expect(await owner.call('set_audience', { slug, visibility: 'private' })).toMatchObject({
    visibility: 'private',
    inheritsAccess: false,
  })
  expect([await visitor(canonical), await gallery(), await rank()]).toEqual([302, false, null])
  expect(await colleague.open(`/a/${slug}/`)).toBe(404)

  expect(await visitor(`${linked.url}`)).toBe(200)
  // The link opens the document to who holds it, not Manage or MCP.
  expect(await rank()).toBeNull()
  await owner.call('revoke_share_link', { id: linked.id })
  expect(await visitor(`${linked.url}`)).toBe(404)
}, 60_000)
