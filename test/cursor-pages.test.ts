import { env } from 'cloudflare:test'
import { base64url } from 'jose'
import { expect, it } from 'vitest'
import { configuration, type Env, type Runtime } from '../src/config'
import type { Member } from '../src/core'
import { listArtefacts } from '../src/core/artefacts'
import { listShortLinks, listShortLinkVisits } from '../src/core/short-links'
import { configuredEnv, setupStorage } from './http'

setupStorage()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const viewer: Member = {
  id: 'viewer',
  kind: 'human',
  name: 'Viewer',
  email: 'viewer@example.test',
  role: 'member',
  affiliation: 'internal',
  status: 'active',
}
// A page that scanned again from the start would read at least one more page of rows than the first.
const slack = 10
type ExportedVisit = {
  code: string
  at: number
  country: string | null
  referrerHost: string | null
  bot: boolean
  browser: string
}

// Runs core on D1 and records the rows read by each statement whose SQL contains the marker.
function measured(marker: string) {
  const reads: number[] = []
  const DB = new Proxy(db, {
    get(target, key) {
      if (key !== 'prepare') {
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
      return (sql: string) => {
        const statement = target.prepare(sql)
        if (!sql.includes(marker)) return statement
        return {
          bind: (...args: unknown[]) => ({
            async all() {
              const result = await statement.bind(...args).all()
              reads.push(result.meta.rows_read)
              return result
            },
          }),
        }
      }
    },
  })
  const runtimeEnv = configuredEnv({ SHORT_ORIGIN: 'https://short.forge.example', DB })
  const config = configuration(runtimeEnv)
  if (!config) throw new Error('Expected a valid test configuration')
  return { reads, core: { env: runtimeEnv, config } satisfies Runtime }
}

function expectFlat(reads: number[], pages: number) {
  expect(reads).toHaveLength(pages)
  expect(reads.every((read) => Number.isInteger(read) && read > 0)).toBe(true)
  expect(Math.max(...reads)).toBeLessThanOrEqual(reads[0] + slack)
}

const viewerRow = `INSERT INTO members (id, kind, name, email, role, status, created_at)
  VALUES ('viewer', 'human', 'Viewer', 'viewer@example.test', 'viewer', 'active', 0)`

async function seedVisits() {
  await db.batch([
    db.prepare(viewerRow),
    db.prepare(`INSERT INTO short_links (id, code, target_url, created_by, created_at, updated_by, updated_at)
      VALUES ('link-a', 'aaa', 'https://example.com/a', 'viewer', 0, 'viewer', 0),
        ('link-b', 'bbb', 'https://example.com/b', 'viewer', 0, 'viewer', 0)`),
    // 700 visits share one millisecond across a page boundary; later IDs then go back in time, seven per millisecond.
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1600)
      INSERT INTO short_link_visits (short_link_id, at, country, referrer_host, bot, browser)
      SELECT CASE WHEN i % 3 = 0 THEN 'link-b' ELSE 'link-a' END,
        CASE WHEN i <= 700 THEN 20000 ELSE 30000 - i / 7 END,
        CASE WHEN i % 2 = 0 THEN 'FR' END, CASE WHEN i % 5 = 0 THEN 'example.org' END, i % 4 = 0,
        'chrome' FROM n`),
  ])
  const { results } = await db
    .prepare(`SELECT l.code, v.at, v.country, v.referrer_host AS referrerHost, v.bot, v.browser
      FROM short_link_visits v JOIN short_links l ON l.id = v.short_link_id ORDER BY v.at, v.id`)
    .all<Omit<ExportedVisit, 'bot'> & { bot: number }>()
  return results.map(({ bot, ...visit }) => ({ ...visit, bot: bot === 1 }))
}

it('exports short-link visit pages from the cursor in one ordered sequence', async () => {
  const ordered = await seedVisits()
  const cases: { code?: string; since?: number }[] = [
    {},
    { code: 'aaa' },
    { since: 29_800 },
    { code: 'bbb', since: 20_000 },
  ]
  for (const filters of cases) {
    const expected = ordered.filter(
      ({ code, at }) =>
        (filters.code === undefined || code === filters.code) &&
        (filters.since === undefined || at >= filters.since),
    )
    const { reads, core } = measured('FROM short_link_visits v')
    const pages: ExportedVisit[][] = []
    let cursor: string | undefined
    do {
      const page = await listShortLinkVisits(core, viewer, { ...filters, cursor })
      pages.push(page.visits)
      cursor = page.nextCursor
    } while (cursor)
    expect(pages.length).toBeGreaterThanOrEqual(2)
    expect(pages).toEqual(
      Array.from({ length: Math.ceil(expected.length / 500) }, (_, page) =>
        expected.slice(page * 500, page * 500 + 500),
      ),
    )
    expectFlat(reads, pages.length)
  }
})

it('refuses a cursor of other filters and stops at a cursor past every visit', async () => {
  await seedVisits()
  const { reads, core } = measured('FROM short_link_visits v')
  const { nextCursor } = await listShortLinkVisits(core, viewer, {})
  for (const filters of [{ code: 'aaa' }, { since: 0 }]) {
    const refused = listShortLinkVisits(core, viewer, { ...filters, cursor: nextCursor })
    await expect(refused).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Cursor belongs to different filters',
    })
  }
  reads.length = 0
  for (const code of [null, 'aaa']) {
    const cursor = base64url.encode(JSON.stringify([code, null, Number.MAX_SAFE_INTEGER, 0]))
    expect(await listShortLinkVisits(core, viewer, { code: code ?? undefined, cursor })).toEqual({
      visits: [],
    })
  }
  expect(reads).toHaveLength(2)
  expect(Math.max(...reads)).toBeLessThanOrEqual(slack)
})

it('starts short-link and artefact list pages at their cursor', async () => {
  await db.batch([
    db.prepare(viewerRow),
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 180)
      INSERT INTO short_links (id, code, target_url, created_by, created_at, updated_by, updated_at)
      SELECT 'link-' || i, printf('c%03d', 180 - i), 'https://example.com/' || i, 'viewer', 0, 'viewer', 0
      FROM n`),
    // Four artefacts share each update time, so page boundaries fall inside ties.
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 180)
      INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
      SELECT printf('00000000-0000-4000-8000-%012d', (i * 37) % 181), 'page-' || i, 'Page', 'private', 1,
        'viewer', 0, 1000 + i / 4 FROM n`),
  ])

  const links = measured('ORDER BY l.code')
  const codes: string[] = []
  let cursor: string | undefined
  do {
    const page = await listShortLinks(links.core, viewer, '', cursor)
    codes.push(...page.shortLinks.map(({ code }) => code))
    cursor = page.nextCursor
  } while (cursor)
  const { results: linkOrder } = await db.prepare('SELECT code FROM short_links ORDER BY code').all<{
    code: string
  }>()
  expect(codes).toEqual(linkOrder.map(({ code }) => code))
  expectFlat(links.reads, 4)

  const artefacts = measured('ORDER BY a.updated_at DESC, a.id LIMIT')
  const slugs: string[] = []
  do {
    const page = await listArtefacts(artefacts.core, viewer, '', cursor)
    slugs.push(...page.artefacts.map(({ slug }) => slug))
    cursor = page.nextCursor
  } while (cursor)
  const { results: artefactOrder } = await db
    .prepare('SELECT slug FROM artefacts WHERE deleted_at IS NULL ORDER BY updated_at DESC, id')
    .all<{ slug: string }>()
  expect(slugs).toEqual(artefactOrder.map(({ slug }) => slug))
  expectFlat(artefacts.reads, 4)
})
