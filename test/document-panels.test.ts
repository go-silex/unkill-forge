import { env } from 'cloudflare:test'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import * as documentReaders from '../src/core/document-readers'
import { apiAccess, forgeTools } from './audience-fixtures'
import {
  addMember,
  createGroup,
  type groupFixture as Fixture,
  groupChange,
  groupFixture,
} from './groups-helpers'
import { type Browser, navigation, read, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>

const slug = 'review'
const key = 'synthetic-share-key'
let fixture: Awaited<ReturnType<typeof Fixture>>
let id: string
let tools: ReturnType<typeof forgeTools>

beforeEach(async () => {
  fixture = await groupFixture()
  tools = forgeTools(fixture.send, await apiAccess(fixture.owner))
  await tools('publish', {
    slug,
    mode: 'replace',
    files: [{ path: 'index.html', content: '<p>Review</p>' }],
    audience: { internalAccess: 'reader' },
  })
  id = (await db.prepare('SELECT id FROM artefacts').first<string>('id')) ?? ''
})

async function text(browser: Browser, path: string, status = 200) {
  const response = await browser.request(path, { headers: navigation })
  expect(response.status).toBe(status)
  return response.text()
}
const room = (browser: Browser, panel: string) => text(browser, `/view/${slug}?_forge_room=1&panel=${panel}`)
const aside = (html: string, name: string) =>
  new RegExp(`<aside[^>]*id="forge-room-panel-${name}"[\\s\\S]*?</aside>`).exec(html)?.[0] ?? ''
const post = (browser: Browser, panel: string, fields: Record<string, string>) =>
  browser.post(`/artefacts/${slug}?panel=${panel}`, { artefactId: id, ...fields })
const field = (html: string, name: string) =>
  new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? ''
const stored = () =>
  db.prepare('SELECT visibility, internal_access AS internal FROM artefacts WHERE id = ?').bind(id).first()

it('returns an action to the panel it came from, with its result and nothing on a reload', async () => {
  const saved = await post(fixture.owner, 'share', { action: 'create-share', key, label: 'Press' })
  expect(saved.status).toBe(303)
  const target = saved.headers.get('location') ?? ''
  expect(target).toMatch(/^\/view\/review\?_forge_room=1&panel=share&flash-id=/)
  const shown = aside(await text(fixture.owner, target), 'share')
  expect(shown).not.toMatch(/^<aside[^>]* hidden/)
  expect(shown).toContain(`${read}/s/${slug}/${key}/`)
  expect(await room(fixture.owner, 'share')).not.toContain(key)

  // A renamed document opens on the same panel at its new address.
  const renamed = await post(fixture.owner, 'details', { action: 'rename', slug: 'renamed' })
  expect(renamed.headers.get('location')).toMatch(/^\/view\/renamed\?_forge_room=1&panel=details&/)
  // Without a panel, an action returns to Details.
  const plain = await fixture.owner.post('/artefacts/renamed', { action: 'tags', tags: 'a', artefactId: id })
  expect(plain.headers.get('location')).toMatch(/^\/view\/renamed\?_forge_room=1&panel=details&/)
})

it('sends the former page to the Details panel, saying nothing about a document one cannot open', async () => {
  const visit = (browser: Browser, path: string) => browser.request(path, { headers: navigation })
  const former = await visit(fixture.owner, `/artefacts/${slug}?panel=share`)
  expect([former.status, former.headers.get('location')]).toEqual([303, `/view/${slug}?panel=details`])
  await tools('set_audience', { slug, internalAccess: 'none' })
  const reader = await addMember(fixture, 'panel-stranger', 'internal')
  for (const name of [slug, 'missing']) {
    const target = (await visit(reader.browser, `/artefacts/${name}`)).headers.get('location')
    expect(target).toBe(`/view/${name}?panel=details`)
    expect((await visit(reader.browser, `${target}&_forge_room=1`)).status).toBe(404)
  }
  // The anchor of the former access section still names a part of the Share panel only.
  const html = await room(fixture.owner, 'details')
  expect(aside(html, 'share')).toContain('id="access"')
  expect(html.match(/id="access"/g)).toHaveLength(1)
})

it('gives a reader the facts and who has access, without any control', async () => {
  await post(fixture.owner, 'share', { action: 'create-share', key, label: 'Press' })
  const reader = await addMember(fixture, 'panel-reader', 'internal')
  const html = await room(reader.browser, 'share')
  const share = aside(html, 'share')
  expect(share).toContain('Who can read this document: everyone in the team and anyone who has a share link.')
  expect(share).toContain('<dt>Internal access</dt><dd>Reader</dd>')
  expect(share).toContain('Only a Manager of this document can change who has access.')
  expect(share).not.toMatch(/<form|<select|Press|share-links/)
  const details = aside(html, 'details')
  expect(details).toContain('<dt>Owner</dt>')
  expect(details).toContain('The link stays the same from one version to the next.')
  expect(details).toContain('index.html')
  expect(details).not.toContain('<form')
  expect((await post(reader.browser, 'share', { action: 'revoke-all', confirmedCount: '1' })).status).toBe(
    404,
  )
})

it('changes only what each form shows, and refuses one from an older page', async () => {
  const partners = await createGroup(fixture.owner, 'partners', 'Partners')
  const guest = await addMember(fixture, 'panel-guest')
  await groupChange(fixture.owner, partners, 'add-member', { memberId: guest.id })
  await tools('set_audience', {
    slug,
    internalAccess: 'reader',
    groups: [{ group: 'partners', access: 'reader' }],
  })
  const snapshot = async () =>
    field(await room(fixture.owner, 'share'), 'grantSnapshot').replaceAll('&quot;', '"')
  const access = (fields: Record<string, string>) =>
    post(fixture.owner, 'share', { action: 'access', ...fields })
  const old = await snapshot()

  expect((await access({ visibility: 'public', grantSnapshot: old })).status).toBe(303)
  expect(await stored()).toEqual({ visibility: 'public', internal: 'reader' })
  expect((await access({ internalAccess: 'none', grantSnapshot: await snapshot() })).status).toBe(303)
  expect(await stored()).toEqual({ visibility: 'public', internal: 'none' })
  expect(await room(guest.browser, 'share')).toContain('Anyone can read this document')
  expect((await access({ groups: '', grantSnapshot: await snapshot() })).status).toBe(303)
  expect(await db.prepare('SELECT COUNT(*) AS n FROM artefact_grants').first('n')).toBe(0)
  expect(await stored()).toEqual({ visibility: 'public', internal: 'none' })
  await access({ groups: 'partners reader', grantSnapshot: old })
  expect(await db.prepare('SELECT COUNT(*) AS n FROM artefact_grants').first('n')).toBe(0)
})

it('opens an active share link at its own address, for a Manager only', async () => {
  await post(fixture.owner, 'share', { action: 'create-share', key, label: 'Press' })
  const html = aside(await room(fixture.owner, 'share'), 'share')
  const link =
    /<a class="forge-button" href="([^"]+\/open)" target="_blank" rel="noopener"/.exec(html)?.[1] ?? ''
  expect(html).toContain('It does not show comments or details.')
  const opened = await fixture.owner.request(link, { headers: navigation })
  expect([opened.status, opened.headers.get('location')]).toEqual([302, `${read}/s/${slug}/${key}/`])

  const reader = await addMember(fixture, 'link-reader', 'internal')
  await text(reader.browser, link, 404)
  await text(fixture.owner, link.replace(slug, 'other'), 404)
  await post(fixture.owner, 'share', { action: 'revoke-share', id: link.split('/')[4] })
  expect(aside(await room(fixture.owner, 'share'), 'share')).not.toContain('/open"')
  await text(fixture.owner, link, 404)
})

it('says who reads and which link lasts from the facts of the document', async () => {
  await tools('set_audience', { slug, internalAccess: 'none', groups: [] })
  const sentence = async () =>
    /Who can read this document: [^<]*/.exec(await room(fixture.owner, 'share'))?.[0]
  expect(await sentence()).toBe('Who can read this document: its owner and the administrators.')
  const gone = await addMember(fixture, 'gone', 'internal')
  await db.prepare('UPDATE artefacts SET owner_id = ?').bind(gone.id).run()
  await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(gone.id).run()
  expect(await sentence()).toBe('Who can read this document: the administrators.')

  await tools('publish', {
    slug: 'single',
    mode: 'replace',
    files: [{ path: 'start.html', content: '<p>Start</p>' }],
  })
  const html = await text(fixture.owner, '/view/single?_forge_room=1&panel=details')
  expect(html).toContain('as long as the document opens on start.html.')
  expect(html).toMatch(new RegExp(`<noscript><a [^>]*href="${read}/a/single/start.html"`))
})

it('says after each change the level now stored and what stays open outside', async () => {
  const notice = async (response: Response) => {
    const html = await text(fixture.owner, response.headers.get('location') ?? '')
    return /data-secret-flash[^>]*><p>([^<]*)|role="status"[^>]*><p>([^<]*)/.exec(html)?.slice(1).join('')
  }
  const share = async (fields: Record<string, string>) => notice(await post(fixture.owner, 'share', fields))
  const access = async (fields: Record<string, string>) =>
    share({
      action: 'access',
      grantSnapshot: field(await room(fixture.owner, 'share'), 'grantSnapshot').replaceAll('&quot;', '"'),
      ...fields,
    })
  const partners = await createGroup(fixture.owner, 'partners', 'Partners')
  const guest = await addMember(fixture, 'notice-guest')
  await groupChange(fixture.owner, partners, 'add-member', { memberId: guest.id })

  // The same values again: nothing is written, and the notice says so.
  expect(await access({ internalAccess: 'reader' })).toBe(
    'Nothing changed. Access level: Internal. Nothing is open outside.',
  )
  expect(await access({ internalAccess: 'editor' })).toMatch(
    /^Access saved\. Access level: Internal\. Nothing/,
  )
  const groupChoice = `partners ${partners.groupId}`
  expect(await access({ groups: '', groupChoice, groupAccess: 'reader' })).toBe(
    'Access saved. Access level: Internal. Still open outside through client groups.',
  )
  expect(await share({ action: 'create-share', key, label: 'Press' })).toContain(
    'Access level: Internal. Still open outside through client groups and share links.',
  )
  expect(await access({ visibility: 'public' })).toMatch(
    /^Access saved\. Access level: Public\. Still open outside through public access.* and share links\.$/,
  )
  await tools('publish', { slug, mode: 'merge', files: [{ path: 'b.html', content: 'b' }] })
  expect(
    await notice(await post(fixture.owner, 'details', { action: 'restore-revision', revision: '1' })),
  ).toMatch(/Access level: Public\. Still open outside through public access/)
  expect(await share({ action: 'revoke-all', confirmedCount: '1' })).toMatch(
    /Access level: Public\. Still open outside through public access(?!.*share links)/,
  )
  await post(fixture.owner, 'details', { action: 'delete' })
  const restored = await fixture.owner.post('/admin/deleted', { action: 'restore', slug, artefactId: id })
  expect(await notice(restored)).toMatch(/^Document restored\. Access level: /)
})

it('keeps a recorded change and says no level when the stored one cannot be read', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const readers = vi.spyOn(documentReaders, 'documentReaders').mockRejectedValue(new Error('synthetic'))
  const saved = await post(fixture.owner, 'share', { action: 'access', internalAccess: 'none' })
  readers.mockRestore()
  expect(saved.status).toBe(303)
  expect(await stored()).toEqual({ visibility: 'private', internal: 'none' })
  expect(logged).toHaveBeenCalledWith('Forge access notice unavailable', 'Error')
  const next = await text(fixture.owner, saved.headers.get('location') ?? '')
  expect(next).toContain('<p>Access saved.</p>')
})
