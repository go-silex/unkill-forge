import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { hashSecret } from '../src/core'
import {
  admin,
  type Browser,
  flashNavigation,
  formValue,
  listedId,
  location,
  manage,
  read,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const shortOrigin = 'https://short.forge.example'
const links = '/links'
const members = '/admin/members'
const code = 'Launch.V1_~-'
const detail = `/links/${code}`
const target = 'https://example.com/campaign'
const create = { action: 'create', code, target }

async function html(browser: Browser, path: string | URL, status = 200) {
  const response = await browser.request(path, { headers: flashNavigation })
  expect(response.status).toBe(status)
  return response.text()
}

async function post(browser: Browser, path: string, values: Record<string, string>, destination: string) {
  const response = await browser.post(path, values)
  expect(response.status).toBe(303)
  const url = location(response)
  expect(url.pathname).toBe(destination)
  return html(browser, url)
}

async function signIn() {
  const send = runtime({ SHORT_ORIGIN: shortOrigin })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  return { send, idp, owner }
}

it('treats short-link routes as unknown and hides their navigation without a short origin', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const unknown = await html(owner, '/unknown', 404)
  expect(await html(owner, links, 404)).toBe(unknown)
  expect(await html(owner, detail, 404)).toBe(unknown)
  expect((await owner.post(links, create)).status).toBe(404)
  expect((await owner.post(detail, { action: 'delete', id: crypto.randomUUID() })).status).toBe(404)
  expect(await html(owner, '/artefacts')).not.toContain('href="/links"')
})

it('shows links to viewers but refuses all viewer mutations and cross-origin creation', async () => {
  const { send, idp, owner } = await signIn()
  const viewer = await idp.signedIn(send, 'viewer')
  expect((await owner.post(links, create, read)).status).toBe(403)
  expect(await html(owner, links)).toContain('No results.')
  const created = await post(owner, links, create, detail)
  const id = formValue(created, 'id')
  const catalogue = await html(viewer, links)
  expect(catalogue).toMatch(/href="\/links" aria-current="page"><svg [^>]*>.*?<\/svg>Short links<\/a>/s)
  expect(catalogue).toContain(`href="${detail}"`)
  expect(catalogue).toContain(`${shortOrigin}/${code}`)
  expect(catalogue).toContain(target)
  expect(catalogue).toContain(`<td>${admin}</td>`)
  expect(catalogue).not.toContain('name="action" value="create"')
  const page = await html(viewer, detail)
  expect(page).toContain('No visits in this period.')
  expect(page).not.toContain('name="id"')
  expect((await viewer.post(links, create)).status).toBe(403)
  expect((await viewer.post(detail, { action: 'retarget', id, target })).status).toBe(403)
  expect((await viewer.post(detail, { action: 'delete', id })).status).toBe(403)
  await html(viewer, detail.toLowerCase(), 404)
})

it('lets publishers create, retarget and confirm deletion without allowing stale forms to edit a reused code', async () => {
  const { send, idp, owner } = await signIn()
  const publisher = await idp.signedIn(send, 'publisher')
  const publisherId = await listedId(owner, members, 'publisher@example.test')
  expect((await owner.post(members, { action: 'role', id: publisherId, role: 'publisher' })).status).toBe(303)
  const initially = await post(publisher, links, create, detail)
  expect(initially).toContain('Short link created.')
  const id = formValue(initially, 'id')
  expect(initially).toMatch(/role="alertdialog".*Delete short link/s)
  expect(initially.match(/name="id"/g)).toHaveLength(2)
  const newTarget = 'https://example.com/updated'
  const edited = await post(publisher, detail, { action: 'retarget', id, target: newTarget }, detail)
  expect(edited).toContain('Short link updated.')
  expect(edited).toContain(newTarget)
  expect(await post(publisher, detail, { action: 'delete', id }, links)).toContain('Short link deleted.')
  await html(publisher, detail, 404)
  const replacement = await post(publisher, links, create, detail)
  expect(formValue(replacement, 'id')).not.toBe(id)
  expect((await publisher.post(detail, { action: 'retarget', target: newTarget, id })).status).toBe(404)
  expect((await publisher.post(detail, { action: 'delete', id })).status).toBe(404)
  const persisted = await html(publisher, detail)
  expect(persisted).toContain(target)
  expect(persisted).not.toContain(newTarget)
  expect((await publisher.post(detail, { action: 'delete' })).status).toBe(400)
  expect((await publisher.post(links, { action: 'create' })).status).toBe(400)
  expect((await publisher.post('/links/%2F', { action: 'delete', id })).status).toBe(404)
  for (const path of [links, detail]) {
    const invalid = await publisher.request(path, {
      method: 'POST',
      headers: { origin: manage },
      body: 'not a form',
    })
    expect(invalid.status).toBe(400)
  }
  expect((await publisher.post(links, create)).status).toBe(409)
  expect((await publisher.post(links, { ...create, target: 'file:///example' })).status).toBe(400)
  const generated = await publisher.post(links, { action: 'create', code: '', target })
  expect(generated.status).toBe(303)
  expect(location(generated).pathname).toMatch(/^\/links\/[A-Za-z0-9]+$/)
})

it('searches both code and external target and preserves the query across pages', async () => {
  const { owner } = await signIn()
  await post(owner, links, create, detail)
  await post(
    owner,
    links,
    { action: 'create', code: 'Other', target: 'https://example.com/other' },
    '/links/Other',
  )
  for (const q of ['LAUNCH', 'campaign']) {
    const found = await html(owner, `${links}?q=${q}`)
    expect(found).toContain(`href="${detail}"`)
    expect(found).not.toContain('href="/links/Other"')
  }
  expect(await html(owner, `${links}?q=missing`)).toContain('No results.')
  await html(owner, `${links}?q=${'a'.repeat(201)}`, 400)
  await db.batch(
    Array.from({ length: 51 }, (_, i) =>
      db
        .prepare(`INSERT INTO short_links (id, code, target_url, created_by, created_at, updated_by, updated_at)
          SELECT ?, ?, ?, id, ?, id, ? FROM members WHERE email = ?`)
        .bind(
          crypto.randomUUID(),
          `Page${String(i).padStart(2, '0')}`,
          target,
          0,
          0,
          `${admin}@example.test`,
        ),
    ),
  )
  const first = await html(owner, `${links}?q=page`)
  expect(first.indexOf('href="/links/Page00"')).toBeLessThan(first.indexOf('href="/links/Page49"'))
  expect(first).not.toContain('href="/links/Page50"')
  const cursor = first.match(/href="(\/links\?q=page&amp;cursor=[^"]+)"/)?.[1]
  if (!cursor) throw new Error('Expected a next page retaining the search')
  const second = await html(owner, cursor.replace('&amp;', '&'))
  expect(second).toContain('href="/links/Page50"')
  expect(second).not.toContain('href="/links/Page49"')
  expect(second).not.toContain('Next page')
})

it('shows lifetime totals and windowed breakdowns without exposing raw referrers', async () => {
  const { owner } = await signIn()
  const id = formValue(await post(owner, links, create, detail), 'id')
  const dayMs = 86_400_000
  const today = Math.floor(Date.now() / dayMs) * dayMs
  const visits = [
    [today, 'FR', 'referrer.example', 0],
    [today, null, null, 1],
    [today - 12 * dayMs, 'DE', 'older.example', 0],
    [today - 50 * dayMs, 'CA', 'oldest.example', 0],
  ] as const
  await db.batch([
    ...visits.map(([at, country, host, bot]) =>
      db
        .prepare(
          'INSERT INTO short_link_visits (short_link_id, at, country, referrer_host, bot, browser) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(id, at, country, host, bot, 'other'),
    ),
    db.prepare('UPDATE short_links SET visits = 4, non_bot_visits = 3 WHERE id = ?').bind(id),
  ])
  const list = await html(owner, links)
  expect(list).toContain('<td>4</td><td>3</td>')
  const recent = await html(owner, `${detail}?days=7`)
  expect(recent).toContain('Lifetime totals')
  expect(recent).toContain('<td>4</td><td>3</td>')
  expect(recent).toContain('<td>2</td><td>1</td>')
  expect(recent).toContain(new Date(today).toISOString().slice(0, 10))
  expect(recent).toContain('>FR</th>')
  expect(recent).toContain('>referrer.example</th>')
  expect(recent).toContain('>Unknown</th>')
  expect(recent).toContain('>No referrer</th>')
  expect(recent).not.toContain('older.example')
  const defaults = await html(owner, detail)
  expect(defaults).toContain('older.example')
  expect(defaults).not.toContain('oldest.example')
  expect(await html(owner, `${detail}?days=90`)).toContain('oldest.example')
  await html(owner, `${detail}?days=14`, 400)
  await html(owner, '/links/%2F', 404)
})

it('shows the share slug and status but never its bearer key or URL', async () => {
  const { owner } = await signIn()
  const slug = 'example-share'
  const shareId = crypto.randomUUID()
  const artefactId = crypto.randomUUID()
  const shareKey = 'Q'.repeat(43)
  const shareUrl = `${read}/s/${slug}/${shareKey}/`
  const ownerEmail = `${admin}@example.test`
  await db.batch([
    db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
        SELECT ?, ?, 'Example', 'private', 1, id, 0, 0 FROM members WHERE email = ?`)
      .bind(artefactId, slug, ownerEmail),
    db
      .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
        SELECT ?, ?, ?, 'synthetic ciphertext', id, 0 FROM members WHERE email = ?`)
      .bind(shareId, artefactId, await hashSecret(shareKey), ownerEmail),
  ])
  const created = await post(owner, links, { ...create, target: shareUrl }, detail)
  for (const page of [created, await html(owner, links)]) {
    expect(page).toContain(`<code>${slug}</code>`)
    expect(page).toContain('forge-badge--ok">Active')
    expect(page).not.toContain(shareKey)
    expect(page).not.toContain(shareId)
  }
  await db.prepare('UPDATE share_links SET revoked_at = ? WHERE id = ?').bind(Date.now(), shareId).run()
  const expired = await html(owner, detail)
  expect(expired).toContain(`<code>${slug}</code>`)
  expect(expired).toContain('forge-badge--warn">Expired')
  await db.prepare('DELETE FROM share_links WHERE id = ?').bind(shareId).run()
  expect(await html(owner, detail)).toContain('<code>Share link</code>')
})
