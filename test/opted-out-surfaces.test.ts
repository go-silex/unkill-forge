import { base64url } from 'jose'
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
// Another document of the same context, which keeps its inherited access: its page must not tell about the first.
const neighbour = 'team-notes'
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
    { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
  ]),
})

// One person with a browser on both origins and an assistant, kept from one operation to the next.
type Answer = Record<string, string | undefined> & {
  artefacts: { slug: string }[]
  revisions: { number: number }[]
  threads: { body: string }[]
}
type Person = {
  visit: (path: string, init?: RequestInit) => Promise<Response>
  page: (path: string) => Promise<string>
  call: (tool: string, args?: object) => Promise<Answer>
  open: (path: string) => Promise<Response>
  frame: (path: string) => Promise<Response>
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
  // A page or file of the read origin, signing in there the first time.
  const open = async (path: string) => {
    let url = new URL(path, read)
    for (let step = 0; step < 6; step++) {
      const response = await reader.request(url, { headers: navigation })
      if (response.status !== 302) return response
      url = new URL(response.headers.get('location') ?? '', url)
      if (url.origin !== manage) continue
      const form = await (await visit(url.href)).text()
      const fields = ['code', 'state', 'nonce', 'return'].map((field) => [field, formValue(form, field)])
      await reader.post(`${read}/_forge/session`, Object.fromEntries(fields), read)
      url = new URL(path, read)
    }
    throw new Error(`Too many redirects for ${path}`)
  }
  // What a frame of the reading room loads, through the redirect that names its revision.
  const frame = async (path: string) => {
    let url = new URL(path, read)
    for (let step = 0; step < 4; step++) {
      const response = await reader.request(url, {
        headers: { ...navigation, 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' },
      })
      if (response.status !== 302) return response
      url = new URL(response.headers.get('location') ?? '', url)
      if (url.origin !== read) throw new Error(`The frame left the read origin for ${path}`)
    }
    throw new Error(`Too many redirects for ${path}`)
  }
  return { visit, page, call, open, frame }
}

const comment = (action: object) => ({
  method: 'POST',
  headers: jsonHeaders,
  body: JSON.stringify(action),
})
const lists = (html: string) => html.includes(`href="/view/${slug}`)
const found = ({ artefacts }: Answer) => artefacts.some((artefact) => artefact.slug === slug)
const shown = (html: string) => Number(/data-catalogue-count="">(\d+)</.exec(html)?.[1])

// Every way to reach the document. Each answers what the person gets: `null` is a 404 or `not_found` and nothing
// else, `absent` a page or list that answers without the document. Any other answer fails the comparison.
type Surface = (person: Person, id: string) => Promise<unknown>
const yes = (found: boolean) => (found ? 'yes' : 'absent')
const status = (code: number) => (code === 404 ? null : code)
const contents = async (response: Response) =>
  response.status === 200 ? yes((await response.text()).includes(text)) : status(response.status)
const kept = 'Kept from the first day'
const tool = (value: Answer, shown: unknown) => (value.error === 'not_found' ? null : (value.error ?? shown))
const surfaces: Record<string, Surface> = {
  catalogue: async ({ page }) => yes(lists(await page('/artefacts'))),
  search: async ({ page }) => yes(lists(await page('/artefacts?q=quarterly'))),
  'number of results': async ({ page }) => shown(await page('/artefacts')),
  'number of search results': async ({ page }) => shown(await page('/artefacts?q=quarterly')),
  'access filter counts': async ({ page }) =>
    [...(await page('/artefacts')).matchAll(/<option value="[^"]*"[^>]*>All[^<(]*\((\d+)\)/g)].map(([, n]) =>
      Number(n),
    ),
  'tag filter and its count': async ({ page }) =>
    /<option value="type-plan"[^>]*>plan([^<]*)</.exec(await page('/artefacts'))?.[1].trim() ?? 'absent',
  'folder page': async ({ page }) => yes(lists(await page('/artefacts?facet=client-acme'))),
  // The Details of a neighbour suggest the values in use, to who may change its tags.
  'suggested values': async ({ visit }) => {
    const response = await visit(`/view/${neighbour}?${roomSessionMarker}=1&panel=details`)
    if (response.status !== 200) return status(response.status)
    const html = await response.text()
    return yes(/<option value="(?:plan|acme)"[^>]*>/.test(html))
  },
  'folder and its count': async ({ page }) => {
    const html = await page('/artefacts')
    const count = /forge-folder__name">acme<\/span>\s*<span class="forge-folder__count">([^<]+)</.exec(
      html,
    )?.[1]
    // The name of a folder comes from documents, so a hidden one must not show its name either.
    expect(html.includes('client-acme')).toBe(count !== undefined)
    return count ?? 'absent'
  },
  cover: async ({ page, visit }) => {
    const src = /src="(\/_forge\/preview\/[^"]+)"/.exec(await page('/artefacts?q=quarterly'))?.[1]
    if (!src) return 'absent'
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
  'canonical address': async ({ open }) => contents(await open(`/a/${slug}/`)),
  file: async ({ open }) => contents(await open(`/a/${slug}/data.txt`)),
  'reading room': async ({ visit }) =>
    status((await visit(`/view/${slug}?${roomSessionMarker}=1&panel=details`)).status),
  // What the room frames, with the read session the canonical address opened.
  'reading room frame': async ({ frame }) => {
    const guest = await frame(`/_forge/guest/${slug}/`)
    if (guest.status !== 200) return status(guest.status)
    const src = /<iframe[^>]* src="([^"]+)"/.exec(await guest.text())?.[1]
    return src ? contents(await frame(src.replaceAll('&amp;', '&'))) : 'no document'
  },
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
  'MCP list': async ({ call }) => yes(found(await call('list_artefacts'))),
  'MCP search': async ({ call }) => yes(found(await call('list_artefacts', { query: 'quarterly' }))),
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
    return tool(
      value,
      value.revisions?.map(({ number }) => number),
    )
  },
  'MCP comments': async ({ call }) => {
    const value = await call('list_comments', { slug })
    return tool(value, value.threads?.find(({ body }) => body === kept)?.body ?? 'absent')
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
  'number of results': [2, 2, 1, 1, 2],
  'number of search results': same(1),
  'access filter counts': [[2], [2], [1], [1], [2]],
  'tag filter and its count': same('(1)'),
  'folder page': same('yes'),
  // Only who manages the neighbour sees its fields.
  'suggested values': ['yes', 'yes', null, null, 'yes'],
  'folder and its count': same('1 document'),
  cover: same(200),
  // Delegated, only the page that shows a cover gives its address.
  'cover by address': same(null),
  'canonical address': same('yes'),
  file: same('yes'),
  'reading room': same(200),
  'reading room frame': same('yes'),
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
  'MCP history': same([1]),
  'MCP comments': same(kept),
  'MCP new comment': same('yes'),
}
// Lists and pages still answer the colleague, with the neighbour alone; all the rest is not found.
const left: Record<string, unknown> = {
  catalogue: 'absent',
  search: 'absent',
  'number of results': 1,
  'number of search results': 0,
  'access filter counts': [1],
  'tag filter and its count': 'absent',
  'folder and its count': 'absent',
  'folder page': 'absent',
  'suggested values': 'absent',
  cover: 'absent',
  favourites: 'absent',
  'MCP list': 'absent',
  'MCP search': 'absent',
}
const optedOut = Object.fromEntries(
  Object.entries(inherited).map(([surface, row]) => [surface, [...row.slice(0, 4), left[surface] ?? null]]),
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
    tags: ['client-acme', 'type-plan'],
    files: [
      { path: 'index.html', content: `<title>Quarterly plan</title><p>${text}</p>` },
      { path: 'data.txt', content: text },
    ],
  })
  expect(published).toMatchObject({ revision: 1 })
  expect(
    await all.owner.call('publish', {
      slug: neighbour,
      context: unit,
      files: [{ path: 'index.html', content: '<title>Team notes</title>' }],
    }),
  ).toMatchObject({ revision: 1 })
  expect(await all.owner.call('add_comment', { slug, body: kept, scope: 'shared' })).toHaveProperty('id')
  const row = await db
    .prepare('SELECT id, owner_id FROM artefacts WHERE slug = ?')
    .bind(slug)
    .first<{ id: string; owner_id: string }>()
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
  expect(archived).toEqual(['yes', 'yes', 'yes', 'yes', 'absent'])
}, 60_000)

it('stays open by its public address and share links until each one is removed', async () => {
  const { owner, colleague } = all
  const visitor = async (url: string) =>
    contents(await send(url, { redirect: 'manual', headers: navigation }))
  const canonical = `${read}/a/${slug}/`
  const gallery = async () =>
    (await (await send(`${read}/?q=quarterly`, { headers: navigation })).text()).includes(slug)
  const first = await owner.call('create_share_link', { slug, label: 'First' })
  const second = await owner.call('create_share_link', { slug, label: 'Second' })
  const links = async () => [await visitor(`${first.url}`), await visitor(`${second.url}`)]
  expect(await links()).toEqual(['yes', 'yes'])
  const opened = { slug, inheritsAccess: false, visibility: 'public' }
  expect(await owner.call('set_audience', opened)).toMatchObject({
    remaining: ['public', 'groups', 'share_links'],
  })

  const rank = async () => {
    const value = await colleague.call('get_artefact', { slug })
    return tool(value, value.access)
  }
  // Public, it is read by all, and the rank of the context still counts for nothing.
  expect([await visitor(canonical), await gallery(), await rank()]).toEqual(['yes', true, 'reader'])
  expect(await links()).toEqual(['yes', 'yes'])
  // A link goes alone: the public address and the other link stay.
  await owner.call('revoke_share_link', { id: first.id })
  expect([await visitor(canonical), await gallery(), ...(await links())]).toEqual(['yes', true, null, 'yes'])
  expect(await owner.call('set_audience', { slug, visibility: 'private' })).toMatchObject({
    visibility: 'private',
    inheritsAccess: false,
  })
  expect([await visitor(canonical), await gallery(), await rank()]).toEqual([302, false, null])
  expect(await contents(await colleague.open(`/a/${slug}/`))).toBeNull()

  // The link opens the document to who holds it, not Manage or MCP.
  expect([...(await links()), await rank()]).toEqual([null, 'yes', null])
  await owner.call('revoke_share_link', { id: second.id })
  expect(await links()).toEqual([null, null])
}, 60_000)

it('answers a refused document as a missing one, and tells a visitor only to sign in', async () => {
  const { owner, colleague } = all
  await owner.call('set_audience', { slug, inheritsAccess: false })
  const missing = 'quarterly-gone'
  const told = async (response: Response, name: string) => ({
    status: response.status,
    headers: [...response.headers]
      .filter(([header]) => !['set-cookie', 'date'].includes(header))
      .map(([header, value]) => [header, value.replaceAll(name, '{slug}')]),
    body: (await response.text()).replaceAll(name, '{slug}'),
  })
  // Signed in without access: status, headers and body are the same for both.
  expect((await colleague.open(`/a/${neighbour}/`)).status).toBe(200)
  for (const path of ['', 'data.txt', 'nothing.css'])
    expect(await told(await colleague.open(`/a/${slug}/${path}`), slug), path).toEqual(
      await told(await colleague.open(`/a/${missing}/${path}`), missing),
    )
  for (const path of [`?${roomSessionMarker}=1`, '/comments', '/notes?revision=1'])
    expect(await told(await colleague.visit(`/view/${slug}${path}`), slug), path).toEqual(
      await told(await colleague.visit(`/view/${missing}${path}`), missing),
    )
  expect(await told(await colleague.frame(`/_forge/guest/${slug}/`), slug)).toEqual(
    await told(await colleague.frame(`/_forge/guest/${missing}/`), missing),
  )
  for (const [name, args] of [
    ['get_artefact', {}],
    ['read_file', { path: 'data.txt' }],
    ['list_revisions', {}],
    ['list_comments', {}],
  ] as const) {
    const answers = [slug, missing].map(async (target) =>
      JSON.stringify(await colleague.call(name, { slug: target, ...args })).replaceAll(target, '{slug}'),
    )
    expect(await answers[0], name).toBe(await answers[1])
  }

  // Without a session, a private document starts the sign-in, as C4 of docs/spec.md says, and a missing one is
  // not found. The redirect names the requested address and nothing of the document, for any of its files.
  const visitor = (path: string, headers: HeadersInit = navigation) =>
    send(`${read}${path}`, { redirect: 'manual', headers })
  expect((await visitor(`/a/${missing}/`)).status).toBe(404)
  for (const path of ['', 'data.txt', 'nothing.css']) {
    const response = await visitor(`/a/${slug}/${path}`)
    expect([path, response.status]).toEqual([path, 302])
    const target = new URL(response.headers.get('location') ?? '')
    expect([target.origin, [...target.searchParams.keys()].sort()]).toEqual([
      manage,
      ['nonce', 'return', 'state'],
    ])
    expect(target.searchParams.get('return')).toBe(base64url.encode(`/a/${slug}/${path}`))
    const said = JSON.stringify(await told(response, slug)).toLowerCase()
    for (const secret of ['quarterly plan', 'text/plain', 'owner', 'acme', text.toLowerCase()])
      expect(said, `${path} ${secret}`).not.toContain(secret)
  }
  const image = {
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Dest': 'image',
    'Sec-Fetch-Mode': 'no-cors',
  }
  expect(await told(await visitor(`/_forge/preview/${slug}`, image), slug)).toEqual(
    await told(await visitor(`/_forge/preview/${missing}`, image), missing),
  )
}, 60_000)
