import { base64url } from 'jose'
import { describe, expect, it } from 'vitest'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import { db } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  groupQueries,
  instance,
  lookups,
  mcp,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { setupStorage } from './http'

// Continuations of the delegated catalogue under long opaque group references. The MCP cursor carries the
// reference, the Manage cursor does not. docs/delegated-conformance.md records the sizes measured here.
setupStorage()
setupDelegatedOperations()

const cursorLimit = 4096
// The longest reference a grant can hold, in UTF-16 units, and the longest query and tag selection.
const referenceLength = 256
const tags = Array.from({ length: 10 }, (_, index) => `${index}`.repeat(32))
const since = 1_750_000_000_000
const count = 51

type Seed = { slug: string; at: number; group?: string; tags?: string[]; title?: string; internal?: boolean }
async function seed(rows: Seed[]) {
  await db.batch(
    rows.flatMap(({ slug, at, group, tags = [], title = slug, internal = false }) => {
      const id = crypto.randomUUID()
      const statements = [
        db
          .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
            updated_at, owner_id, internal_access) VALUES (?1, ?2, ?3, 'private', 1, 'founder', ?4, ?4, 'founder', ?5)`)
          .bind(id, slug, title, at, internal ? 'reader' : 'none'),
        db
          .prepare('INSERT INTO artefact_tags (artefact_id, tag) SELECT ?, value FROM json_each(?)')
          .bind(id, JSON.stringify(tags)),
      ]
      if (group === undefined) return statements
      const grants = prepareDelegatedGrants([{ reference: group, affiliation: 'internal', access: 'reader' }])
      return [...statements, upsertDelegatedGrants(db, { id, actorId: 'founder', now: 1 }, instance, grants)]
    }),
  )
}
const matches = (prefix: string, row: Omit<Seed, 'slug' | 'at'>, from = since) =>
  Array.from({ length: count }, (_, index) => ({ ...row, slug: `${prefix}-${index}`, at: from + index }))

// Fifty-two documents under `group` and every tag of `selected`, with `query` in their title. The last one is
// also readable without the group. Older and newer ones, which both pages would show, each miss one filter only.
// Returns the slugs to list with and without the query, newest first.
async function catalogue(
  group: string,
  { query, selected = tags }: { query?: string; selected?: string[] } = {},
) {
  const title = query
  const found = [
    { slug: 'open', at: since - 5, group, tags: selected, title, internal: true },
    ...matches('match', { group, tags: selected, title }),
  ]
  const around = (at: number, edge: string) => [
    { slug: `ungrouped-${edge}`, at, tags: selected, title, internal: true },
    // A reference that a cut of the selected one would match.
    { slug: `shorter-${edge}`, at: at + 1, group: group.slice(0, -1), tags: selected, title, internal: true },
    ...selected.map((missing, index) => ({
      slug: `untagged-${edge}-${index}`,
      at: at + 2 + index,
      group,
      tags: selected.filter((tag) => tag !== missing),
      title,
    })),
    ...(query ? [{ slug: `untitled-${edge}`, at: at + 20, group, tags: selected }] : []),
  ]
  await seed([...around(since - 100, 'old'), ...found, ...around(since + 100, 'new')])
  const searched = found.map(({ slug }) => slug).reverse()
  return { searched, all: query ? ['untitled-new', ...searched, 'untitled-old'] : searched }
}

type Page = { artefacts: { slug: string }[]; nextCursor?: string }
const slugs = ({ artefacts }: Page) => artefacts.map(({ slug }) => slug)
const decoded = (cursor: string) => JSON.parse(new TextDecoder().decode(base64url.decode(cursor)))
const outcomes = async () => (await audits()).map(({ detail }) => detail.outcome)

async function lister(subject: string) {
  const bearer = await token(subject)
  return async (
    args: object,
  ): Promise<{ isError: boolean; value: Page & { error: string; message: string } }> =>
    toolResult(await mcp(bearer, 'list_artefacts', args))
}

describe('an MCP continuation under the longest group reference', () => {
  // Measured cursor lengths, without a query and with one of 200 units in the same characters.
  it.each([
    ['ASCII', 'g', 951, 1218],
    ['escaped', '"', 1292, 1826],
    ['three-byte', '群', 1634, 2434],
  ])('keeps every filter on both pages in %s characters', async (_kind, unit, plain, searched) => {
    const reference = unit.repeat(referenceLength)
    const query = unit.repeat(200)
    const expected = await catalogue(reference, { query })
    application.answer = confirm({ groups: [reference] })
    const list = await lister('user-1')
    for (const [length, listed, filters] of [
      [plain, expected.all, { group: reference, tags }],
      [searched, expected.searched, { group: reference, tags, query }],
    ] as const) {
      const first = await list(filters)
      const cursor = `${first.value.nextCursor}`
      const second = await list({ ...filters, cursor })
      expect([...slugs(first.value), ...slugs(second.value)]).toEqual(listed)
      expect(second.value.nextCursor).toBeUndefined()
      expect(cursor).toHaveLength(length)
    }
    expect(lookups()).toHaveLength(4)
    expect(groupQueries().map(({ body }) => body.describe)).toEqual(Array(4).fill([reference]))
  })

  it('is refused whole once its cursor passes the limit', async () => {
    // Control characters take six bytes each: only they fill a cursor, in both the reference and the query.
    const reference = '\u0001'.repeat(referenceLength)
    const query = '\u0001'.repeat(200)
    const filters = { group: reference, tags, query }
    const expected = await catalogue(reference, { query })
    application.answer = confirm({ groups: [reference] })
    const list = await lister('user-1')
    const first = await list(filters)
    expect(slugs(first.value)).toEqual(expected.searched.slice(0, 50))
    expect(first.value.nextCursor).toHaveLength(4258)
    const second = await list({ ...filters, cursor: first.value.nextCursor })
    expect(second).toMatchObject({ isError: true, value: { error: 'invalid_input' } })
    expect(second.value.artefacts).toBeUndefined()
    expect(await outcomes()).toEqual(['allowed', 'failed'])

    // Without the query, the last page is within reach.
    const plain = `${(await list({ group: reference, tags })).value.nextCursor}`
    expect(slugs((await list({ group: reference, tags, cursor: plain })).value)).toEqual(
      expected.all.slice(50),
    )
    expect(plain).toHaveLength(2658)
  })

  it('accepts a cursor up to the limit, and neither a longer nor a cut one', async () => {
    const reference = '群'.repeat(referenceLength)
    const filters = { group: reference, tags }
    await catalogue(reference)
    application.answer = confirm({ groups: [reference] })
    const list = await lister('user-1')
    const cursor = `${(await list(filters)).value.nextCursor}`
    // The same position in more bytes: only the length differs.
    const sized = (bytes: number) => {
      const text = new TextEncoder().encode(JSON.stringify(decoded(cursor)))
      const padded = new Uint8Array(bytes).fill(32)
      padded.set(text)
      return base64url.encode(padded)
    }
    const longest = sized(3072)
    expect(longest).toHaveLength(cursorLimit)
    expect(slugs((await list({ ...filters, cursor: longest })).value)).toEqual(['match-0', 'open'])
    const changed = [
      { ...filters, cursor: sized(3073) },
      { ...filters, cursor: cursor.slice(0, -1) },
      { ...filters, cursor: cursor.slice(0, cursorLimit / 4) },
      { ...filters, group: reference.slice(0, -1), cursor },
      { ...filters, tags: tags.slice(1), cursor },
      { ...filters, query: 'match', cursor },
      { tags, cursor },
    ]
    for (const args of changed)
      expect(await list(args)).toMatchObject({ isError: true, value: { error: 'invalid_input' } })
    expect(await outcomes()).toEqual(['allowed', 'allowed', ...changed.map(() => 'failed')])
  })

  it('confers nothing: the live lookup alone decides what a cursor reaches', async () => {
    const reference = '群'.repeat(referenceLength)
    const filters = { group: reference, tags }
    await catalogue(reference)
    application.answer = confirm({ groups: [reference] })
    const list = await lister('user-1')
    const cursor = `${(await list(filters)).value.nextCursor}`
    expect(slugs((await list({ ...filters, cursor })).value)).toEqual(['match-0', 'open'])

    // Another person with the same groups cannot continue it.
    const other = await lister('user-2')
    const restart = {
      isError: true,
      value: { error: 'invalid_input', message: expect.stringMatching(/restart/) },
    }
    expect(await other({ ...filters, cursor })).toMatchObject(restart)

    // Withdrawn, the cursor restarts. Even with the digest of the current facts, it lists only what they give.
    application.answer = confirm()
    expect(await list({ ...filters, cursor })).toMatchObject(restart)
    await seed(matches('later', { internal: true }, since + 1000))
    const current = decoded(`${(await list({})).value.nextCursor}`)[4]
    const forged = base64url.encode(JSON.stringify([...decoded(cursor).slice(0, 4), current]))
    expect(slugs((await list({ ...filters, cursor: forged })).value)).toEqual(['open'])

    application.answer = confirm({ groups: [reference] }, [reference])
    expect((await list({ ...filters, cursor })).value).toEqual({ artefacts: [] })
    application.answer = (call) =>
      call.path.endsWith('/groups') ? 'fail' : confirm({ groups: [reference] })(call)
    expect(await list({ ...filters, cursor })).toMatchObject({
      isError: true,
      value: { error: 'unavailable', retryable: true },
    })
  })
})

describe('a Manage continuation under a long group reference', () => {
  const decode = (value: string) => value.replaceAll('&amp;', '&')
  const documents = (html: string) => [
    ...new Set(
      Array.from(html.matchAll(/href="\/artefacts\/([a-z0-9-]+)" aria-label="Details/g), ([, s]) => s),
    ),
  ]
  const next = (html: string) => decode(/href="(\/artefacts\?[^"]*cursor=[^"]*)"/.exec(html)?.[1] ?? '')
  const address = (group: string, cursor?: string) =>
    `/artefacts?${new URLSearchParams([
      ['group', group],
      ['tag', tags[0]],
      ...(cursor === undefined ? [] : [['cursor', cursor]]),
    ])}`

  it('has a cursor of one size, bound to the exact reference and to the live facts', async () => {
    const session = await signedIn('alice', 'user-1')
    // The selection whose MCP cursor is refused.
    const reference = '\u0001'.repeat(referenceLength)
    const query = '\u0001'.repeat(200)
    const expected = await catalogue(reference, { query, selected: [tags[0]] })
    await seed(matches('short', { group: 'g', tags: [tags[0]] }))
    application.answer = confirm({ groups: [reference, 'g'] })
    const open = async (path: string) => {
      const response = await visit(session, path)
      return { status: response.status, html: await response.text() }
    }
    const cursorOf = (path: string) => `${new URL(path, 'https://forge.example').searchParams.get('cursor')}`

    const first = await open(address(reference))
    const following = next(first.html)
    const second = await open(following)
    expect([...documents(first.html), ...documents(second.html)]).toEqual(expected.all)
    expect(next(second.html)).toBe('')
    const cursor = cursorOf(following)
    const searched = await open(`${address(reference)}&${new URLSearchParams({ q: query })}`)
    const rest = next(searched.html)
    expect([...documents(searched.html), ...documents((await open(rest)).html)]).toEqual(expected.searched)
    expect(cursorOf(rest)).toHaveLength(cursor.length)
    const short = cursorOf(next((await open(address('g'))).html))
    expect([cursor.length, short.length]).toEqual([231, 231])

    const refused = [
      address(reference.slice(0, -1), cursor),
      address('g', cursor),
      `${address(reference, cursor)}&q=match`,
      address(reference, cursor).replace(tags[0], tags[1]),
      address(reference, cursor.slice(0, -1)),
      address(reference, cursor.padEnd(cursorLimit + 1, 'A')),
    ]
    for (const path of refused) {
      const page = await open(path)
      expect(page.status).toBe(400)
      expect(documents(page.html)).toEqual([])
    }

    // Withdrawn, one document of the last page stays readable: the continuation offers to restart, not that page.
    application.answer = confirm()
    const changed = await open(following)
    expect(changed.status).toBe(200)
    expect(documents(changed.html)).toEqual([])
    expect(changed.html).toContain('Return to the first page')
    const restarted = await open(address(reference))
    expect(documents(restarted.html)).toEqual(['open'])
    expect(restarted.html).not.toContain('Return to the first page')
    expect(await outcomes()).toEqual([
      ...Array(5).fill('allowed'),
      ...refused.map(() => 'failed'),
      'allowed',
      'allowed',
    ])
  })

  it("passes the application's own cursor whole, whatever its length", async () => {
    const session = await signedIn('alice', 'user-1')
    const bearer = await token('user-1b')
    const long = '群"&'.repeat(cursorLimit)
    application.answer = (call) =>
      call.path.endsWith('/groups')
        ? {
            status: 200,
            body: { ...call.body, groups: [], next_cursor: call.body.search?.cursor ? null : long },
          }
        : confirm()(call)
    const html = await (await visit(session, '/groups?for=catalogue')).text()
    const path = decode(/href="(\/groups\?[^"]*cursor=[^"]*)"/.exec(html)?.[1] ?? '')
    expect((await visit(session, path)).status).toBe(200)
    const { value } = await toolResult(await mcp(bearer, 'list_groups'))
    expect((await toolResult(await mcp(bearer, 'list_groups', { cursor: value.nextCursor }))).isError).toBe(
      false,
    )
    expect(groupQueries().map(({ body }) => body.search?.cursor)).toEqual([undefined, long, undefined, long])
  })
})
