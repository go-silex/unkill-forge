import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import { createShareLink, deleteArtefact, publish, revokeShareLink, setAudience } from '../src/core/artefacts'
import {
  admin,
  type Browser,
  configuredEnv,
  documentPage,
  expectEntryBody,
  flashNavigation,
  type Handle,
  navigation,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const slug = 'release-report'
const detail = `/artefacts/${slug}`
const label = 'Release preview'
const content = '<h1>Release report</h1>'
const statsPath = (id: string) => `${detail}/share-links/${id}`

async function fixture(locale: 'en' | 'fr' = 'en') {
  const send = runtime({ LOCALE: locale })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const env = configuredEnv({ LOCALE: locale })
  const config = configuration(env)
  const member = await env.DB.prepare(
    'SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?',
  )
    .bind(`${admin}@example.test`)
    .first<Member>()
  if (!config || !member) throw new Error('Expected an active admin and test configuration')
  const core = { env, config }
  await publish(core, member, {
    slug,
    title: 'Release report',
    mode: 'replace',
    files: [{ path: 'index.html', content }],
  })
  const link = await createShareLink(core, member, { slug, label })
  const key = new URL(link.url).pathname.split('/')[3]
  if (!key) throw new Error('Expected a bearer segment in the share URL')
  return { send, idp, owner, core, member, link, key }
}

async function html(
  browser: Browser,
  path: string,
  { status = 200, key }: { status?: number; key?: string } = {},
) {
  const response = await browser.request(path, { headers: flashNavigation })
  expect(response.status).toBe(status)
  const body = await response.text()
  if (key) expect(body.includes(key), 'HTML must not disclose the share key').toBe(false)
  return body
}

async function visit(send: Handle, url: string, country: string, host: string, bot = false) {
  // runtime waits for the visit's waitUntil work before returning this response.
  const response = await send(url, {
    headers: {
      ...navigation,
      'User-Agent': bot ? 'curl/8.0' : 'Mozilla/5.0 Chrome/128.0.0.0',
      Referer: `https://${host}/hidden-path?hidden-query=1`,
    },
    cf: { country },
  })
  expect(response.status).toBe(200)
  expectEntryBody(await response.text(), content)
}

it('shows managers link totals, the last visit and the statistics link without the key', async () => {
  const { send, idp, core, member, link, key } = await fixture()
  await setAudience(core, member, slug, { internalAccess: 'manager' })
  const manager = await idp.signedIn(send, 'manager')
  const before = await html(manager, documentPage(slug), { key })
  expect(before).toContain('Visits: 0 · Non-bot visits: 0')
  expect(before).toContain('No visits yet.')

  await visit(send, link.url, 'FR', 'recent.example')
  await visit(send, link.url, 'DE', 'older.example', true)
  const after = await html(manager, documentPage(slug), { key })
  expect(after).toContain(label)
  expect(after).toContain('Visits: 2 · Non-bot visits: 1')
  expect(after).toMatch(/First visit <time\b[^>]*>[^<]+<\/time>.*Last visit <time\b/s)
  expect(after).toContain(`href="${statsPath(link.id)}">Statistics</a>`)
  expect(await html(manager, statsPath(link.id), { key })).toContain('Visit statistics')
})

it('shows lifetime totals and windowed breakdowns without exposing the key or raw referrer', async () => {
  const { send, owner, core, link, key } = await fixture()
  await visit(send, link.url, 'DE', 'older.example', true)
  const earlier = Date.now() - 12 * 86_400_000
  await core.env.DB.batch([
    core.env.DB.prepare('UPDATE share_link_visits SET at = ? WHERE share_link_id = ?').bind(earlier, link.id),
    core.env.DB.prepare('UPDATE share_links SET first_visit_at = ? WHERE id = ?').bind(earlier, link.id),
  ])
  await visit(send, link.url, 'FR', 'recent.example')

  const path = statsPath(link.id)
  const defaults = await html(owner, path, { key })
  expect(defaults).toContain(`href="/view/${slug}?panel=share">Back to document</a>`)
  expect(defaults).toContain(`<h1 class="forge-title"><span><span>${label}</span></span></h1>`)
  expect(defaults).toContain(`<dt>First visit</dt><dd><time datetime="${new Date(earlier).toISOString()}"`)
  expect(defaults).toContain('<dt>Last visit</dt><dd><time datetime=')
  expect(defaults).toContain('value="30" selected')
  expect(defaults).toContain('<th scope="row">Last 30 days</th><td>2</td><td>1</td>')
  expect(defaults).toContain(`>${new Date(earlier).toISOString().slice(0, 10)}</th>`)
  expect(defaults).toContain('>DE</th>')
  expect(defaults).toContain('>older.example</th>')

  const recent = await html(owner, `${path}?days=7`, { key })
  expect(recent).toContain('value="7" selected')
  expect(recent).toContain('value="90"')
  expect(recent).toContain('<th scope="row">Lifetime totals</th><td>2</td><td>1</td>')
  expect(recent).toContain('<th scope="row">Last 7 days</th><td>1</td><td>1</td>')
  expect(recent).toMatch(/<h3>By day \(UTC\)<\/h3>.*<th scope="row">\d{4}-\d{2}-\d{2}<\/th>/s)
  expect(recent).toContain('>FR</th>')
  expect(recent).toContain('>recent.example</th>')
  expect(recent).not.toContain('older.example')
  expect(recent).not.toContain('hidden-path')
  expect(recent).not.toContain('hidden-query')
  await html(owner, `${path}?days=14`, { status: 400, key })
})

it('does not expose link statistics to editors', async () => {
  const { send, idp, link, key } = await fixture()
  const editor = await idp.signedIn(send, 'editor')
  expect(await html(editor, documentPage(slug), { key })).not.toContain(statsPath(link.id))
  const denied = await html(editor, statsPath(link.id), { status: 404, key })
  expect(await html(editor, statsPath(crypto.randomUUID()), { status: 404, key })).toBe(denied)
})

it('returns not found for unknown links, revoked links and deleted artefacts', async () => {
  const { owner, core, member, link, key } = await fixture()
  const missing = await html(owner, statsPath(crypto.randomUUID()), { status: 404, key })
  expect(missing).toContain('The requested item was not found.')
  await revokeShareLink(core, member, link.id)
  expect(await html(owner, statsPath(link.id), { status: 404, key })).toBe(missing)

  const active = await createShareLink(core, member, { slug })
  await deleteArtefact(core, member, slug)
  expect(await html(owner, statsPath(active.id), { status: 404 })).toBe(missing)
})

it('localizes the artefact summary and the statistics page in French', async () => {
  const { owner, link, key, member, core } = await fixture('fr')
  const unlabeled = await createShareLink(core, member, { slug })
  const page = await html(owner, documentPage(slug), { key })
  expect(page).toContain('Visites : 0 · Visites hors robots : 0')
  expect(page).toContain('Aucune visite pour l’instant.')
  expect(page).toContain(`href="${statsPath(link.id)}">Statistiques</a>`)

  const stats = await html(owner, statsPath(unlabeled.id), { key })
  expect(stats).toContain(`href="/view/${slug}?panel=share">Retour au document</a>`)
  expect(stats).toContain('Statistiques de visite')
  expect(stats).toContain('Aucune visite sur cette période.')
  expect(stats).toContain('<h1 class="forge-title"><span><span>Sans libellé</span></span></h1>')
})
