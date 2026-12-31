import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, type groupFixture as Fixture, groupFixture, page } from './groups-helpers'
import { type Browser, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>

const family = (prefix: string, en: string) => ({ prefix, label: { en, fr: en } })
const facets = JSON.stringify([{ ...family('client-', 'Client'), folders: true }, family('type-', 'Type')])
const key = 'synthetic-share-key'
let fixture: Awaited<ReturnType<typeof Fixture>>
let tools: ReturnType<typeof forgeTools>
let id: string

async function publish(slug: string, tags: string[], internalAccess = 'reader') {
  await tools('publish', {
    slug,
    title: `Report ${slug}`,
    mode: 'replace',
    files: [{ path: 'index.html', content: '<p>Report</p>' }],
    tags,
    audience: { internalAccess },
  })
  return (await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')) ?? ''
}

beforeEach(async () => {
  fixture = await groupFixture({ CATALOGUE_FACETS: facets })
  tools = forgeTools(fixture.send, await apiAccess(fixture.owner))
  id = await publish('plan', ['client-acme', 'type-report', 'draft'])
})

const room = (browser: Browser, extra = '&panel=details') => page(browser, `/view/plan?_forge_room=1${extra}`)
const details = (html: string) =>
  /<aside[^>]*id="forge-room-panel-details"[\s\S]*?<\/aside>/.exec(html)?.[0] ?? ''
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const post = (browser: Browser, fields: Record<string, string>) =>
  browser.post('/artefacts/plan?panel=details', { artefactId: id, ...fields })
const tags = async () =>
  (
    await db
      .prepare('SELECT tag FROM artefact_tags WHERE artefact_id = ? ORDER BY tag')
      .bind(id)
      .all<{ tag: string }>()
  ).results.map(({ tag }) => tag)
const updatedAt = async () =>
  String(await db.prepare('SELECT updated_at AS at FROM artefacts WHERE id = ?').bind(id).first('at'))

describe('the fields of a document', () => {
  it('offers the values in use, and changes one family without touching the other tags', async () => {
    await publish('other', ['client-globex'])
    // Archiving a document keeps its values in use.
    await tools('set_artefact_archived', { slug: 'other', archived: true })
    // A value that only an unreadable document uses is not offered.
    const editor = await addMember(fixture, 'field-editor', 'internal')
    await publish('secret', ['client-hidden'], 'none')
    await tools('set_audience', { slug: 'plan', internalAccess: 'editor' })
    const html = details(await room(editor.browser))
    const offered = Array.from(
      html.matchAll(/<option value="([^"]*)"( selected)?/g),
      ([, value, on]) => value + (on ?? ''),
    )
    expect(offered).toEqual(['', 'acme selected', 'globex', '', 'report selected'])
    expect(html).toContain('does not change who can read it')

    const save = (fields: Record<string, string>) =>
      post(editor.browser, { action: 'family', family: 'client-', value: '', added: '', ...fields })
    expect((await save({ value: 'globex' })).status).toBe(303)
    expect(await tags()).toEqual(['client-globex', 'draft', 'type-report'])
    await save({ value: 'globex', added: 'initech' })
    expect(await tags()).toEqual(['client-initech', 'draft', 'type-report'])
    await save({})
    expect(await tags()).toEqual(['draft', 'type-report'])
    // Neither an invalid value, another tag nor an unknown family is written.
    const refused: Record<string, string>[] = [{ added: 'Not valid' }, { family: 'draft', added: 's' }]
    for (const fields of refused) {
      await save(fields)
      expect(await tags()).toEqual(['draft', 'type-report'])
    }
    // The plain field shows and replaces only the tags of no family.
    expect(details(await room(editor.browser))).toMatch(/name="tags" value="draft"/)
    await post(editor.browser, { action: 'tags', tags: 'final, urgent' })
    await post(editor.browser, { action: 'tags', tags: 'type-memo' })
    expect(await tags()).toEqual(['final', 'type-report', 'urgent'])
  })

  it('shows a reader the values alone, and refuses their change', async () => {
    const reader = await addMember(fixture, 'field-reader', 'internal')
    const html = details(await room(reader.browser))
    expect(html).toContain('<dt>Client</dt><dd>acme</dd><dt>Type</dt><dd>report</dd>')
    expect(html).not.toMatch(/<form|<select|<input/)
    const family = { action: 'family', family: 'client-', value: '', added: '' }
    const title = { action: 'title', title: 'Taken', updatedAt: await updatedAt() }
    for (const fields of [family, title, { action: 'archive' }])
      expect((await post(reader.browser, fields)).status).toBe(404)
    expect(await tags()).toHaveLength(3)
  })

  it('refuses a title typed over a newer version', async () => {
    const old = await updatedAt()
    const save = (title: string, at: string) => post(fixture.owner, { action: 'title', title, updatedAt: at })
    await save('First', old)
    await save('Second', old)
    expect(await room(fixture.owner)).toContain('<title>First')
    await save('Second', await updatedAt())
    expect(await room(fixture.owner)).toContain('<title>Second')
  })
})

it('returns each of these changes to the Details panel, with its notice there', async () => {
  const saved: Record<string, string>[] = [
    { action: 'title', title: 'Renamed', updatedAt: await updatedAt() },
    { action: 'family', family: 'client-', value: '', added: 'initech' },
    { action: 'archive' },
    { action: 'unarchive' },
  ]
  for (const fields of saved) {
    const target = (await post(fixture.owner, fields)).headers.get('location') ?? ''
    expect(target).toMatch(/^\/view\/plan\?_forge_room=1&panel=details&flash-id=/)
    expect(details(await page(fixture.owner, target))).toContain('Changes saved.')
  }
})

describe('an archived document', () => {
  it('leaves the lists, shows under its own filter with folders and search, and comes back', async () => {
    await publish('memo', ['client-globex'])
    expect(await page(fixture.owner, '/artefacts?archived=1')).toContain('No results')
    expect((await post(fixture.owner, { action: 'archive' })).status).toBe(303)

    const slugs = async (query: string) =>
      Array.from(
        (await page(fixture.owner, `/artefacts${query}`)).matchAll(/href="\/view\/([a-z]+)"/g),
        ([, slug]) => slug,
      )
    expect(new Set(await slugs('?archived='))).toEqual(new Set(['memo']))
    for (const query of [
      '',
      '&facet=client-acme',
      '&q=plan',
      '&facet=client-acme&q=report&sort=title&mine=1',
    ])
      expect(new Set(await slugs(`?archived=1${query}`))).toEqual(new Set(['plan']))
    for (const query of ['&facet=client-globex', '&q=memo', '&favourites=1'])
      expect(await slugs(`?archived=1${query}`)).toEqual([])
    const list = await page(fixture.owner, '/artefacts?archived=1')
    // Its folders are those of the archived documents: each opens on them, and leads back to them.
    const cards = (html: string) =>
      Array.from(html.matchAll(/class="forge-folder" href="([^"]+)"/g), ([, href]) => href)
    const back = async (query: string) =>
      /class="forge-page-link" href="([^"]+)">\s*All folders/.exec(
        await page(fixture.owner, `/artefacts?${query}`),
      )?.[1]
    expect(cards(list)).toEqual(['/artefacts?facet=client-acme&amp;archived=1'])
    for (const folder of ['facet=client-acme', 'facet=client-globex', 'unfiled=1']) {
      expect(await back(`${folder}&archived=1`)).toBe('/artefacts?archived=1')
      expect(await back(folder)).toBe('/artefacts')
    }
    expect(list).not.toContain('client-globex')
    const folder = await page(fixture.owner, '/artefacts?facet=client-acme&archived=1')
    expect(text(folder)).toMatch(/acme .*Archived documents/)
    expect(await page(fixture.owner, '/artefacts')).not.toContain('client-acme')
    for (const query of ['archived=0', 'archived=1&archived=1'])
      expect((await fixture.owner.request(`/artefacts?${query}`)).status).toBe(400)

    const reader = await addMember(fixture, 'archive-reader', 'internal')
    const read = await room(reader.browser, '')
    expect(read).toContain('This document is archived.')
    expect(read).not.toContain('value="unarchive"')
    const html = await room(fixture.owner, '')
    expect(html).toContain('This document is archived.')
    expect(html).toContain('value="unarchive"')
    await post(fixture.owner, { action: 'unarchive' })
    expect(await room(fixture.owner)).not.toContain('This document is archived')
    expect(new Set(await slugs(''))).toEqual(new Set(['memo', 'plan']))
  })

  it('says before archiving that people outside keep their access', async () => {
    const html = await room(fixture.owner)
    expect(html).toContain('including people outside the team and anyone with an active share link')
  })
})

describe('the history of outside sharing', () => {
  const history = async (browser = fixture.owner, extra = '&panel=details') => {
    const html = details(await room(browser, extra))
    const section = /Sharing outside the team<\/summary>[\s\S]*?<\/details>/.exec(html)?.[0]
    if (section === undefined) return undefined
    return Array.from(
      section.matchAll(/<strong>([^<]*)<\/strong><p[^>]*>([\s\S]*?)<\/p>/g),
      ([, what, meta]) => [what, text(meta).split('·')[1].trim()],
    )
  }

  it('gives a Manager each opening and removal, with who did it', async () => {
    expect(await history()).toEqual([])
    const colleague = await addMember(fixture, 'colleague', 'internal')
    await createGroup(fixture.owner, 'partners', 'Partners')
    await createGroup(fixture.owner, 'team', 'Team', 'internal')
    await tools('set_audience', {
      slug: 'plan',
      groups: [
        { group: 'partners', access: 'reader' },
        { group: 'team', access: 'manager' },
      ],
    })
    await post(fixture.owner, { action: 'create-share', key, label: 'Press' })
    await db
      .prepare("INSERT INTO group_members SELECT id, ?1, ?1, 1 FROM groups WHERE slug = 'team'")
      .bind(colleague.id)
      .run()
    expect(await history(colleague.browser)).toHaveLength(2)
    await tools('set_visibility', { slug: 'plan', visibility: 'public' })
    await tools('set_visibility', { slug: 'plan', visibility: 'private' })
    await post(fixture.owner, { action: 'create-share', key: `${key}-2`, label: 'Board' })
    await post(colleague.browser, { action: 'revoke-all', confirmedCount: '2' })
    await tools('set_audience', { slug: 'plan', groups: [{ group: 'team', access: 'manager' }] })
    const seen = await history()
    expect(seen?.map(([what]) => what)).toEqual([
      'Closed to: external group Partners',
      'Closed to: share link “Board”',
      'Closed to: share link “Press”',
      'Opened to: share link “Board”',
      'Closed to: everyone (public)',
      'Opened to: everyone (public)',
      'Opened to: share link “Press”',
      'Opened to: external group Partners',
    ])
    expect(seen?.map(([, who]) => who === 'you')).toEqual([true, false, false, true, true, true, true, true])
    const html = await room(fixture.owner)
    expect(html.slice(html.indexOf('Sharing outside the team'))).not.toMatch(new RegExp(`${key}|/s/plan`))

    const editor = await addMember(fixture, 'history-editor', 'internal')
    await tools('set_audience', { slug: 'plan', internalAccess: 'editor' })
    expect(await history(editor.browser)).toBeUndefined()
  })

  it('reads the older entries for what they say, and pages through them', async () => {
    await createGroup(fixture.owner, 'partners', 'Partners')
    const insert = db.prepare(
      'INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json) VALUES (?, ?, NULL, ?, ?, ?)',
    )
    const created = Number(
      await db.prepare("SELECT created_at FROM groups WHERE slug = 'partners'").first('created_at'),
    )
    const entry = (at: number, action: string, detail: object) =>
      insert.bind(crypto.randomUUID(), at, action, id, JSON.stringify(detail))
    const grant = (group: string) => ({ group, access: 'reader' })
    await db.batch([
      // Recorded without a change, then before groups existed.
      entry(created + 1, 'artefact.visibility', { visibility: 'private' }),
      entry(created + 2, 'artefact.audience', {
        before: { internalAccess: 'none' },
        after: { internalAccess: 'reader' },
      }),
      // Without a name or an affiliation: one group still exists, the other does not.
      entry(created + 3, 'artefact.audience', {
        before: { internalAccess: 'reader', groups: [] },
        after: { internalAccess: 'reader', groups: [grant('gone'), grant('partners')] },
      }),
      // A group of this name created later is not the one recorded.
      entry(created - 1, 'artefact.audience', {
        before: { internalAccess: 'reader', groups: [] },
        after: { internalAccess: 'reader', groups: [grant('partners')] },
      }),
    ])
    expect(await history()).toEqual([
      ['Opened to: a group', 'a person not named here'],
      ['Opened to: external group Partners', 'a person not named here'],
      ['Opened to: a group', 'a person not named here'],
    ])
    // Each change carries an earlier date than the one written before it, as overlapping writes can.
    await db.batch(
      Array.from({ length: 21 }, (_, n) =>
        entry(created + 100 - n, 'artefact.visibility', { visibility: n % 2 ? 'private' : 'public' }),
      ),
    )
    const first = await history()
    expect(first).toHaveLength(20)
    const more = /href="[^"]*?&amp;(sharing=[^"]+)"/.exec(details(await room(fixture.owner)))?.[1]
    expect(await history(fixture.owner, `&panel=details&${more}`)).toHaveLength(4)
    // The link says where the page stops in this document's 24 events, not in the audit of the instance.
    expect(JSON.parse(atob(more?.split('=')[1] ?? ''))).toEqual([id, 5])
  })
})
