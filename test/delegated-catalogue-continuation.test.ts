import { base64url } from 'jose'
import { describe, expect, it } from 'vitest'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import { artefact, db, inheriting, unit } from './actor-projection-helpers'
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

// Continuations of the delegated catalogue under the longest selections. The MCP cursor carries the query
// and the tags, the Manage cursor neither.
setupStorage()
setupDelegatedOperations()

const cursorLimit = 4096
// The longest tag selection; a query holds up to 200 units.
const tags = Array.from({ length: 10 }, (_, index) => `${index}`.repeat(32))
const since = 1_750_000_000_000
const count = 51
const group = 'grp-team'
// What the person holds: the rank of the unit, and one group that other documents grant.
const held = { contexts: [inheriting(unit, { inherited_rank: 'reader' })] }
const facts = { ...held, groups: [group] }

// `inherited` documents sit in the person's unit; the others in a unit where they hold nothing.
type Seed = { slug: string; at: number; group?: string; tags?: string[]; title?: string; inherited?: boolean }
async function seed(rows: Seed[]) {
  await db.batch(
    rows.flatMap(({ slug, at, group, tags = [], title = slug, inherited = false }) => {
      const id = crypto.randomUUID()
      const statements = [
        db
          .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
            updated_at, owner_id, internal_access, context_ref, context_instance)
            VALUES (?1, ?2, ?3, 'private', 1, 'founder', ?4, ?4, 'founder', 'none', ?5, ?6)`)
          .bind(id, slug, title, at, inherited ? unit : 'ctx-unit-b', instance),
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

// Fifty-two readable documents with every tag of `selected` and `query` in their title: all but one through
// the group. Older and newer ones, which both pages would show, each miss one filter or the right to read.
// Returns the slugs to list with and without the query, newest first.
async function catalogue({ query, selected = tags }: { query?: string; selected?: string[] } = {}) {
  const title = query
  const found = [
    { slug: 'open', at: since - 5, tags: selected, title, inherited: true },
    ...matches('match', { group, tags: selected, title }),
  ]
  const around = (at: number, edge: string) => [
    { slug: `unreadable-${edge}`, at, tags: selected, title },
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

describe('an MCP continuation under the longest selection', () => {
  // Measured cursor lengths, without a query and with one of 200 units in the same characters.
  it.each([
    ['ASCII', 'g', 608, 875],
    ['escaped', '"', 608, 1142],
    ['three-byte', '群', 608, 1408],
    ['control', '\u0001', 608, 2208],
  ])('keeps every filter on both pages in %s characters', async (_kind, character, plain, searched) => {
    const query = character.repeat(200)
    const expected = await catalogue({ query })
    application.answer = confirm(facts)
    const list = await lister('user-1')
    const lengths: number[] = []
    for (const [listed, filters] of [
      [expected.all, { tags }],
      [expected.searched, { tags, query }],
    ] as const) {
      const first = await list(filters)
      const cursor = `${first.value.nextCursor}`
      const second = await list({ ...filters, cursor })
      expect([...slugs(first.value), ...slugs(second.value)]).toEqual(listed)
      expect(second.value.nextCursor).toBeUndefined()
      lengths.push(cursor.length)
    }
    expect(lengths).toEqual([plain, searched])
    expect(searched).toBeLessThan(cursorLimit)
    expect(lookups()).toHaveLength(4)
    expect(groupQueries()).toEqual([])
  })

  it('accepts a cursor up to the limit, and neither a longer nor a cut one', async () => {
    const filters = { tags }
    await catalogue()
    application.answer = confirm(facts)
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
      { ...filters, cursor: cursor.slice(0, cursor.length / 2) },
      { ...filters, group, cursor },
      { tags: tags.slice(1), cursor },
      { ...filters, query: 'match', cursor },
      { cursor },
    ]
    for (const args of changed)
      expect(await list(args)).toMatchObject({ isError: true, value: { error: 'invalid_input' } })
    expect(await outcomes()).toEqual(['allowed', 'allowed', ...changed.map(() => 'denied')])
  })

  it('confers nothing: the live lookup alone decides what a cursor reaches', async () => {
    const filters = { tags }
    await catalogue()
    application.answer = confirm(facts)
    const list = await lister('user-1')
    const cursor = `${(await list(filters)).value.nextCursor}`
    expect(slugs((await list({ ...filters, cursor })).value)).toEqual(['match-0', 'open'])

    // Another person with the same facts cannot continue it.
    const other = await lister('user-2')
    const restart = {
      isError: true,
      value: { error: 'invalid_input', message: expect.stringMatching(/restart/) },
    }
    expect(await other({ ...filters, cursor })).toMatchObject(restart)

    // Withdrawn, the cursor restarts. Even with the digest of the current facts, it lists only what they give.
    application.answer = confirm(held)
    expect(await list({ ...filters, cursor })).toMatchObject(restart)
    await seed(matches('later', { inherited: true }, since + 1000))
    const current = decoded(`${(await list({})).value.nextCursor}`)[4]
    const forged = base64url.encode(JSON.stringify([...decoded(cursor).slice(0, 4), current]))
    expect(slugs((await list({ ...filters, cursor: forged })).value)).toEqual(['open'])

    application.answer = () => 'fail'
    expect(await list({ ...filters, cursor })).toMatchObject({
      isError: true,
      value: { error: 'unavailable', retryable: true },
    })
  })
})

describe('a Manage continuation under the longest selection', () => {
  const decode = (value: string) => value.replaceAll('&amp;', '&')
  const documents = (html: string) => [
    ...new Set(
      Array.from(
        html.matchAll(/href="\/view\/([a-z0-9-]+)\?panel=details" aria-label="Details/g),
        ([, s]) => s,
      ),
    ),
  ]
  const next = (html: string) => decode(/href="(\/artefacts\?[^"]*cursor=[^"]*)"/.exec(html)?.[1] ?? '')
  const address = (cursor?: string) =>
    `/artefacts?${new URLSearchParams([
      ['tag', tags[0]],
      ...(cursor === undefined ? [] : [['cursor', cursor]]),
    ])}`

  it('has a cursor of one size, bound to the exact selection and to the live facts', async () => {
    const session = await signedIn('alice', 'user-1')
    const query = '\u0001'.repeat(200)
    const expected = await catalogue({ query, selected: [tags[0]] })
    application.answer = confirm(facts)
    const open = async (path: string) => {
      const response = await visit(session, path)
      return { status: response.status, html: await response.text() }
    }
    const cursorOf = (path: string) => `${new URL(path, 'https://forge.example').searchParams.get('cursor')}`

    const first = await open(address())
    const following = next(first.html)
    const second = await open(following)
    expect([...documents(first.html), ...documents(second.html)]).toEqual(expected.all)
    expect(next(second.html)).toBe('')
    const cursor = cursorOf(following)
    const searched = await open(`${address()}&${new URLSearchParams({ q: query })}`)
    const rest = next(searched.html)
    expect([...documents(searched.html), ...documents((await open(rest)).html)]).toEqual(expected.searched)
    expect([cursor.length, cursorOf(rest).length]).toEqual([231, 231])

    const refused = [
      `${address(cursor)}&q=match`,
      `${address(cursor)}&group=${group}`,
      address(cursor).replace(tags[0], tags[1]),
      address(cursor.slice(0, -1)),
      address(cursor.padEnd(cursorLimit + 1, 'A')),
    ]
    for (const path of refused) {
      const page = await open(path)
      expect(page.status).toBe(400)
      expect(documents(page.html)).toEqual([])
    }

    // Withdrawn, one document of the last page stays readable: the continuation offers to restart, not that page.
    application.answer = confirm(held)
    const changed = await open(following)
    expect(changed.status).toBe(200)
    expect(documents(changed.html)).toEqual([])
    expect(changed.html).toContain('Return to the first page')
    const restarted = await open(address())
    expect(documents(restarted.html)).toEqual(['open'])
    expect(restarted.html).not.toContain('Return to the first page')
    expect(await outcomes()).toEqual([
      ...Array(4).fill('allowed'),
      ...refused.map(() => 'denied'),
      'allowed',
      'allowed',
    ])
  })

  it("passes the application's own cursor whole, whatever its length", async () => {
    const session = await signedIn('alice', 'user-1')
    const bearer = await token('user-1b')
    const long = '群"&'.repeat(cursorLimit)
    await artefact({ slug: 'mine' })
    const manager = confirm({ contexts: [inheriting(unit, { inherited_rank: 'manager' })] })
    application.answer = (call) =>
      call.path.endsWith('/groups')
        ? {
            status: 200,
            body: { ...call.body, groups: [], next_cursor: call.body.search?.cursor ? null : long },
          }
        : manager(call)
    const html = await (await visit(session, '/groups?artefact=mine')).text()
    const path = decode(/href="(\/groups\?[^"]*cursor=[^"]*)"/.exec(html)?.[1] ?? '')
    expect((await visit(session, path)).status).toBe(200)
    const groups = async (args: object) =>
      toolResult(await mcp(bearer, 'list_groups', { slug: 'mine', ...args }))
    const { value } = await groups({})
    expect((await groups({ cursor: value.nextCursor })).isError).toBe(false)
    expect(groupQueries().map(({ body }) => body.search?.cursor)).toEqual([undefined, long, undefined, long])
  })
})
