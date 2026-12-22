import { describe, expect, it } from 'vitest'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import { artefact, db, grantReference } from './actor-projection-helpers'
import {
  application,
  type Call,
  confirm,
  type DirectoryEntry,
  directory,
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

setupStorage()
setupDelegatedOperations()

const decode = (value: string) => value.replaceAll('&amp;', '&')
const matches = (html: string, pattern: RegExp) => [
  ...new Set([...html.matchAll(pattern)].map(([, value]) => decode(value))),
]
// What a page really offers: the documents it lists, the groups it lets the reader choose, and the
// text of the selected group.
const documents = (html: string) => matches(html, /href="\/artefacts\/([a-z0-9-]+)" aria-label="Details/g)
const choices = (html: string) => matches(html, /href="(\/artefacts\?[^"]*)" aria-label="Filter [^"]*"/g)
const chosen = (html: string) =>
  /<select name="group">.*?<option value="[^"]+" selected[^>]*>([^<]*)</s.exec(html)?.[1].trim()
const nextPage = (html: string) =>
  decode(/href="(\/groups\?[^"]*cursor=[^"]*)"/.exec(html)?.[1] ?? '') || undefined

async function open(session: { cookie: string }, path: string) {
  application.calls = []
  const response = await visit(session, path)
  expect(response.status).toBe(200)
  return response.text()
}

// The application's search, with the page size that Forge asks for.
const paged =
  (entries: Record<string, DirectoryEntry>) =>
  (call: Call): ReturnType<typeof application.answer> => {
    const { search } = call.body
    if (!search) return directory({}, entries)(call)
    const start = Number(search.cursor ?? 0)
    const found = Object.keys(entries).filter((ref) =>
      entries[ref].label?.toLowerCase().includes(search.text.toLowerCase()),
    )
    const refs = found.slice(start, start + search.limit)
    const described = confirm()({ ...call, body: { ...call.body, search: undefined, describe: refs } })
    if (described === 'fail') return described
    const groups = (described.body as { groups: { ref: string }[] }).groups.map((group) => ({
      ...group,
      label: entries[group.ref].label,
      active: entries[group.ref].active ?? true,
    }))
    const next_cursor = start + search.limit < found.length ? String(start + search.limit) : null
    return { status: 200, body: { ...call.body, groups, next_cursor } }
  }

describe('the group filter of the delegated Manage catalogue', () => {
  it.each([98, 99, 150])(
    'offers and applies the visible group beside %i better-used references',
    async (count) => {
      const session = await signedIn('alice', 'user-1')
      const bearer = await token('user-2')
      const ids: string[] = []
      for (let at = 1; at <= 7; at++) ids.push(await artefact({ slug: `doc-${at}`, internal: 'reader', at }))
      await grantReference(ids[0], 'grp-field', 'reader')
      // Hidden or inactive, each is granted on two documents and grp-field on one.
      const others = Array.from({ length: count }, (_, index) => `other-${index}`)
      for (let at = 0; at < count; at += 50) {
        const grants = prepareDelegatedGrants(
          others
            .slice(at, at + 50)
            .map((reference) => ({ reference, affiliation: 'internal', access: 'reader' })),
        )
        const pair = 1 + at / 25
        for (const id of ids.slice(pair, pair + 2))
          await upsertDelegatedGrants(db, { id, actorId: 'founder', now: 1 }, instance, grants).run()
      }
      application.answer = directory(
        {},
        {
          ...Object.fromEntries(others.map((ref) => [ref, { active: true }])),
          'other-0': { label: 'Archived team', active: false },
          'grp-field': { label: 'Field team' },
          'grp-empty': { label: 'Empty team' },
        },
      )

      // Without a selection, the page names no group and asks the application about none.
      const all = await open(session, '/artefacts')
      expect(documents(all)).toHaveLength(7)
      expect(all).toContain('formaction="/groups"')
      expect(all).not.toMatch(/other-|grp-| team</)
      expect(lookups()).toHaveLength(1)
      expect(groupQueries()).toEqual([])

      const offered: string[] = []
      let path: string | undefined = '/groups?for=catalogue'
      while (path) {
        const html = await open(session, path)
        expect(html).not.toContain('other-1')
        expect(lookups()).toHaveLength(1)
        expect(groupQueries()).toHaveLength(1)
        offered.push(...choices(html))
        path = nextPage(html)
      }
      expect(offered).toEqual(['/artefacts?group=grp-field', '/artefacts?group=grp-empty'])

      const filtered = await open(session, offered[0])
      expect(documents(filtered)).toEqual(['doc-1'])
      expect(chosen(filtered)).toBe('Field team')
      expect(lookups()).toHaveLength(1)
      expect(groupQueries().map(({ body }) => body.describe)).toEqual([['grp-field']])

      const empty = await open(session, offered[1])
      expect(documents(empty)).toEqual([])
      expect(chosen(empty)).toBe('Empty team')

      // Hidden, inactive and unknown selections give one answer, which names nothing.
      const refused: string[] = []
      for (const ref of ['other-1', 'other-0', 'unknown']) {
        const html = await open(session, `/artefacts?group=${ref}`)
        expect(documents(html)).toEqual([])
        expect(chosen(html)).toBe('Unavailable')
        expect(html).not.toContain('Archived team')
        refused.push(html.replaceAll(ref, 'REF'))
      }
      expect(new Set(refused).size).toBe(1)

      const listed = async (group: string) => {
        application.calls = []
        const { value } = await toolResult(await mcp(bearer, 'list_artefacts', { group }))
        expect(lookups()).toHaveLength(1)
        expect(groupQueries()).toHaveLength(1)
        return value.artefacts.map(({ slug }: { slug: string }) => slug)
      }
      expect(await listed('grp-field')).toEqual(['doc-1'])
      for (const ref of ['other-1', 'other-0', 'unknown']) expect(await listed(ref)).toEqual([])
    },
  )

  it('reaches later groups past a page of inactive ones and keeps every filter', async () => {
    const session = await signedIn('alice', 'user-1')
    const entries = Object.fromEntries(
      Array.from({ length: 45 }, (_, index) => [
        `grp/${index} &`,
        { label: `Team ${index}`, active: index >= 20 },
      ]),
    )
    application.answer = paged(entries)
    const filters =
      'q=field+guide&visibility=groups&facet=client-a&facet=type-b&group=grp-old&favourites=1&sort=title&view=list'

    // The form submits its empty fields too.
    const first = await open(session, `/groups?${filters}&tag=&for=catalogue`)
    expect(first).toContain('Team 19')
    expect(choices(first)).toEqual([])
    const second = nextPage(first)
    if (!second) throw new Error('Expected a second page')
    expect(groupQueries().map(({ body }) => body.search)).toEqual([{ text: '', limit: 20 }])

    const html = await open(session, second)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries().map(({ body }) => body.search)).toEqual([{ text: '', limit: 20, cursor: '20' }])
    expect(choices(html)).toHaveLength(20)
    const expected = new URLSearchParams(filters)
    expect(decode(html)).toContain(`href="/artefacts?${expected}"`)
    expected.set('group', 'grp/20 &')
    expect(choices(html)[0]).toBe(`/artefacts?${expected}`)
    // A new search keeps them as well.
    for (const [name, value] of expected)
      if (name !== 'group') expect(html).toContain(`<input type="hidden" name="${name}" value="${value}"`)

    const last = await open(session, nextPage(html) ?? '')
    expect(choices(last)).toHaveLength(5)
    expect(nextPage(last)).toBeUndefined()
  })

  it('offers no search to an external actor and refuses a malformed or unconfirmed one', async () => {
    const session = await signedIn('alice', 'user-1')
    for (const query of ['for=other', 'for=catalogue&artefact=doc', 'q=field', 'for=catalogue&unknown=1'])
      expect((await visit(session, `/groups?${query}`)).status).toBe(400)
    expect(application.calls).toEqual([])

    application.answer = confirm({ affiliation: 'external' })
    expect(await open(session, '/artefacts')).not.toContain('formaction="/groups"')
    expect((await visit(session, '/groups?for=catalogue')).status).toBe(403)
    // A copied address names no group the application would describe, like an unknown one.
    await artefact({ slug: 'open', visibility: 'public' })
    const copied = await open(session, '/artefacts?group=grp-1')
    expect(groupQueries()).toEqual([])
    expect(documents(copied)).toEqual([])
    expect(chosen(copied)).toBe('Unavailable')
    expect(copied).not.toContain('Label grp-1')
    application.answer = (call) => (call.path.endsWith('/groups') ? 'fail' : confirm()(call))
    expect((await visit(session, '/groups?for=catalogue')).status).toBe(503)
    expect((await visit(session, '/artefacts?group=grp-1')).status).toBe(503)
    expect((await visit(session, '/artefacts')).status).toBe(200)
  })
})
