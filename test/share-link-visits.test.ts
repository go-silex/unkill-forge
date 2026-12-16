import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import { configuration, type Env } from '../src/config'
import type { Member } from '../src/core'
import { purgeArtefact } from '../src/core/purge'
import {
  admin,
  botTokenContext,
  configuredEnv,
  createdBotId,
  flashNavigation,
  type Handle,
  location,
  read,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const chrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const page = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'User-Agent': chrome }
const download = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'empty', 'User-Agent': chrome }
// MCP results are JSON parsed from tool text.
type Call = (name: string, args?: object) => Promise<ReturnType<typeof JSON.parse>>

async function bot(send: Handle, name = 'Share owner'): Promise<Call> {
  const owner = await mockProvider().signedIn(send, admin)
  expect((await owner.post('/admin/bots', { action: 'create', name })).status).toBe(303)
  const id = await createdBotId(name)
  const created = await owner.post('/admin/bots', {
    action: 'token',
    id,
    name: 'Share token',
    ...(await botTokenContext(id)),
  })
  const tokenPage = await owner.request(location(created), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await tokenPage.text())?.[1]
  if (!token) throw new Error('Expected a bot token')
  return async (name: string, args: object = {}) => {
    const response = await send('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    expect(response.status).toBe(200)
    const { result } = await response.json<{ result: { content: { text: string }[] } }>()
    return JSON.parse(result.content[0].text)
  }
}

async function shared(call: Call, slug = 'deck') {
  await call('publish', {
    slug,
    mode: 'replace',
    files: [
      {
        path: 'index.html',
        content: '<link rel="stylesheet" href="site.css"><a href="report.pdf" download>PDF</a>',
      },
      { path: 'site.css', content: 'body{}' },
      { path: 'report.pdf', content: '%PDF-1.4\n%%EOF' },
      { path: 'notes.html', content: '<p>Notes</p>' },
    ],
  })
  const share = await call('create_share_link', { slug, label: 'Client' })
  return { ...share, key: new URL(share.url).pathname.split('/')[3] as string }
}

it('excludes known preview fetches of the HTML entry without excluding other navigation', async () => {
  const send = runtime()
  const call = await bot(send)
  const { id, url } = await shared(call)
  const agents = [
    'WhatsApp/2.24.20.89',
    'facebookexternalhit/1.1',
    'Facebot/1.0',
    'LinkedInBot/1.0',
    'Slackbot-LinkExpanding 1.0',
    'Discordbot/2.0',
    'TelegramBot/1.0',
    'SkypeUriPreview/1.0',
    'Twitterbot/1.0',
  ]
  const stats = () => call('get_share_link_stats', { slug: 'deck', id, days: 7 })
  for (const agent of agents) {
    for (const range of [undefined, 'bytes=0-9']) {
      const headers: Record<string, string> = { Accept: 'text/html', 'User-Agent': agent }
      if (range) headers.Range = range
      const response = await send(url, { headers })
      expect(response.status).toBe(range ? 206 : 200)
    }
  }
  expect((await stats()).stats).toMatchObject({ visits: 0, nonBotVisits: 0 })

  for (const agent of ['curl/8.0', `${chrome} WhatsApp/2.24.20.89`]) {
    expect((await send(url, { headers: { Accept: 'text/html', 'User-Agent': agent } })).status).toBe(200)
  }
  expect((await stats()).stats.visits).toBe(2)

  const subpage = await send(new URL('notes.html', url), {
    headers: { Accept: 'text/html', 'User-Agent': 'Twitterbot/1.0' },
  })
  expect(subpage.status).toBe(200)
  expect(await subpage.text()).toBe('<p>Notes</p>')
  expect((await stats()).stats.visits).toBe(3)

  for (const agent of agents) {
    const response = await send(new URL('report.pdf', url), {
      headers: { ...download, 'User-Agent': agent },
    })
    expect(response.status).toBe(200)
  }
  const link = (await call('list_share_links', { slug: 'deck' })).shareLinks[0]
  expect(link).toMatchObject({ id, visits: 3 + agents.length })
  expect((await stats()).stats.visits).toBe(3 + agents.length)
})

it('counts page views and downloads, but not subresources, frames, prefetches, redirects or unserved files', async () => {
  const send = runtime()
  const call = await bot(send)
  const { id, url, key } = await shared(call)
  const open = (path: string, headers: Record<string, string>, init: RequestInit = {}) =>
    send(new URL(path, url), { headers, redirect: 'manual', ...init })

  expect(
    (
      await open('', page, {
        headers: { ...page, Referer: 'https://mail.example/inbox' },
        cf: { country: 'FR' },
      })
    ).status,
  ).toBe(200)
  const pdf = await open('report.pdf', download)
  expect(pdf.status).toBe(200)
  expect(pdf.headers.get('cache-control')).toBe('private, no-store')
  // Without fetch metadata, a request accepting HTML counts; this one is a bot by its user agent.
  expect((await open('', { Accept: 'text/html', 'User-Agent': 'curl/8.0' })).status).toBe(200)
  expect((await open('report.pdf', { ...download, Range: 'bytes=999-' })).status).toBe(416)
  for (const [path, headers, method] of [
    ['site.css', { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'style' }],
    ['', { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' }],
    ['report.pdf', { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'embed' }],
    ['', { ...page, 'Sec-Purpose': 'prefetch;prerender' }],
    ['', page, 'HEAD'],
    ['missing.html', page],
  ] as [string, Record<string, string>, string?][])
    await open(path, headers, method ? { method } : {})
  expect((await open(url.slice(0, -1), page)).status).toBe(301)

  const [link] = (await call('list_share_links', { slug: 'deck' })).shareLinks
  expect(link).toMatchObject({ id, visits: 3, nonBotVisits: 2 })
  expect(link.firstVisitAt).toBeLessThanOrEqual(link.lastVisitAt)
  expect((await call('get_artefact', { slug: 'deck' })).shareLinks).toEqual([link])
  const stats = await call('get_share_link_stats', { slug: 'deck', id, days: 7 })
  expect(stats).toMatchObject({ ...link, stats: { days: 7, visits: 3, nonBotVisits: 2 } })
  expect(stats.stats.byCountry).toEqual([
    { country: null, visits: 2, nonBotVisits: 1 },
    { country: 'FR', visits: 1, nonBotVisits: 1 },
  ])
  expect(stats.stats.byReferrer).toEqual([
    { host: null, visits: 2, nonBotVisits: 1 },
    { host: 'mail.example', visits: 1, nonBotVisits: 1 },
  ])
  const { results } = await db.prepare('SELECT * FROM share_link_visits ORDER BY id').all()
  expect(Object.keys(results[0] ?? {}).sort()).toEqual(
    ['at', 'bot', 'browser', 'country', 'id', 'referrer_host', 'share_link_id'].sort(),
  )
  expect(results.map(({ browser, bot }) => [browser, bot])).toEqual([
    ['chrome', 0],
    ['chrome', 0],
    ['other', 1],
  ])
  expect(JSON.stringify([results, stats])).not.toContain(key)
})

it('limits share-link statistics to managers and active links of the named live artefact', async () => {
  const send = runtime()
  const call = await bot(send)
  const editor = await bot(send, 'Share editor')
  const { id } = await shared(call)
  await shared(call, 'other')
  expect(await editor('get_share_link_stats', { slug: 'deck', id })).toMatchObject({ error: 'forbidden' })
  expect(await call('get_share_link_stats', { slug: 'other', id })).toMatchObject({ error: 'not_found' })
  expect(await call('get_share_link_stats', { slug: 'deck', id, days: 366 })).toMatchObject({
    error: 'invalid_input',
  })
  expect((await call('get_share_link_stats', { slug: 'deck', id })).stats).toMatchObject({
    days: 30,
    visits: 0,
  })
  await call('delete_artefact', { slug: 'deck' })
  expect(await call('get_share_link_stats', { slug: 'deck', id })).toMatchObject({ error: 'not_found' })
  const { id: revoked } = await shared(call, 'third')
  await call('revoke_share_link', { id: revoked })
  expect(await call('get_share_link_stats', { slug: 'third', id: revoked })).toMatchObject({
    error: 'not_found',
  })
})

it('serves the file when the visit write fails', async () => {
  const send = runtime()
  const call = await bot(send)
  const { url } = await shared(call)
  await db.prepare('DROP TABLE share_link_visits').run()
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const response = await send(new URL('report.pdf', url), { headers: download })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('%PDF-1.4\n%%EOF')
    expect(logged).toHaveBeenCalledWith('Forge share visit tracking failed')
  } finally {
    logged.mockRestore()
  }
  expect((await call('list_share_links', { slug: 'deck' })).shareLinks[0]).toMatchObject({
    visits: 0,
    lastUsedAt: expect.any(Number),
  })
})

it('keeps the earliest and latest visit times when visits are written out of order', async () => {
  const send = runtime()
  const call = await bot(send)
  const { url } = await shared(call)
  const now = vi.spyOn(Date, 'now')
  try {
    for (const at of [2_000_000, 1_000_000, 1_500_000]) {
      now.mockReturnValue(at)
      expect((await send(url, { headers: page })).status).toBe(200)
    }
  } finally {
    now.mockRestore()
  }
  expect((await call('list_share_links', { slug: 'deck' })).shareLinks[0]).toMatchObject({
    visits: 3,
    firstVisitAt: 1_000_000,
    lastVisitAt: 2_000_000,
  })
})

it('drains share-link visits in bounded steps before purging the link', async () => {
  const send = runtime()
  const call = await bot(send)
  const { id: shareId } = await shared(call)
  await db
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO share_link_visits (share_link_id, at, bot, browser) SELECT ?, i, 0, 'chrome' FROM n`)
    .bind(shareId)
    .run()
  const artefact = await db.prepare("SELECT id FROM artefacts WHERE slug = 'deck'").first<string>('id')
  await call('delete_artefact', { slug: 'deck' })
  const member = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?')
    .bind(`${admin}@example.test`)
    .first<Member>()
  const config = configuration(configuredEnv())
  if (!artefact || !member || !config) throw new Error('Expected an artefact, an admin and a configuration')
  const core = { env: configuredEnv(), config }
  const count = (table: string) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')

  expect(await purgeArtefact(core, member, artefact)).toEqual({ done: false })
  expect([await count('share_link_visits'), await count('share_links')]).toEqual([44, 1])
  let done = false
  for (let step = 0; step < 5 && !done; step++) done = (await purgeArtefact(core, member, artefact)).done
  expect(done).toBe(true)
  expect([await count('share_link_visits'), await count('share_links'), await count('artefacts')]).toEqual([
    0, 0, 0,
  ])
  expect((await send(`${read}/s/deck/x/`)).status).toBe(404)
})
