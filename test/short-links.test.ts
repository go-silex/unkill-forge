import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { classifyVisit } from '../src/core/visits'
import {
  admin,
  botTokenContext,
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
const short = 'https://short.forge.example'
const withShort = () => runtime({ SHORT_ORIGIN: short })
const shortTools = [
  'create_short_link',
  'update_short_link',
  'delete_short_link',
  'list_short_links',
  'get_short_link_stats',
  'list_short_link_visits',
]
const linkedInApp =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.29'
const chrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

async function rpc(send: Handle, token: string, method: string, params: object) {
  const response = await send('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  expect(response.status).toBe(200)
  return (await response.json<{ result: Record<string, unknown> }>()).result
}

async function bot(send: Handle, name = 'Short publisher') {
  const owner = await mockProvider().signedIn(send, admin)
  expect((await owner.post('/admin/bots', { action: 'create', name })).status).toBe(303)
  const id = await createdBotId(name)
  const created = await owner.post('/admin/bots', {
    action: 'token',
    id,
    name: 'Short token',
    ...(await botTokenContext(id)),
  })
  const page = await owner.request(location(created), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await page.text())?.[1]
  if (!token) throw new Error('Expected a bot token')
  return {
    id,
    token,
    async call(name: string, args: object = {}) {
      const result = (await rpc(send, token, 'tools/call', { name, arguments: args })) as {
        content: { text: string }[]
      }
      return JSON.parse(result.content[0].text)
    },
  }
}

function visit(send: Handle, path: string, headers: Record<string, string> = {}, country?: string) {
  return send(`${short}${path}`, { headers, redirect: 'manual', ...(country ? { cf: { country } } : {}) })
}

it('keeps two origins, tools and instructions when SHORT_ORIGIN is unset', async () => {
  const send = runtime({ SHORT_ORIGIN: '' })
  const { token } = await bot(send)
  const { tools } = (await rpc(send, token, 'tools/list', {})) as { tools: { name: string }[] }
  expect(tools.map((tool) => tool.name)).not.toContain('create_short_link')
  const init = await rpc(send, token, 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  })
  expect(init.instructions).not.toContain('Short links')
  expect((await send(`${short}/anything`)).status).toBe(404)
  expect((await runtime({ SHORT_ORIGIN: read })('/')).status).toBe(503)
})

it('redirects external targets with query forwarding and records only derived visit fields', async () => {
  const send = withShort()
  const publisher = await bot(send)
  const { tools } = (await rpc(send, publisher.token, 'tools/list', {})) as { tools: { name: string }[] }
  expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(shortTools))
  const init = await rpc(send, publisher.token, 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  })
  expect(init.instructions).toContain('Short links are public')
  expect((init.instructions as string).length).toBeLessThanOrEqual(4000)

  const created = await publisher.call('create_short_link', {
    target: 'https://example.com/landing?utm_source=a&keep=1#top',
    code: 'Promo',
  })
  expect(created).toEqual({
    code: 'Promo',
    url: `${short}/Promo`,
    target: { type: 'url', url: 'https://example.com/landing?utm_source=a&keep=1#top' },
    visits: 0,
    nonBotVisits: 0,
    createdBy: { id: publisher.id, name: 'Short publisher', kind: 'bot' },
    createdAt: expect.any(Number),
    updatedAt: expect.any(Number),
  })

  const human = await visit(
    send,
    '/Promo?utm_source=b&x=1',
    { 'User-Agent': linkedInApp, Referer: 'https://www.linkedin.com/feed/' },
    'FR',
  )
  expect(human.status).toBe(302)
  expect(human.headers.get('location')).toBe('https://example.com/landing?keep=1&utm_source=b&x=1#top')
  expect(human.headers.get('cache-control')).toBe('private, no-store')
  expect(human.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  expect(human.headers.get('x-robots-tag')).toBe('noindex')
  expect(human.headers.get('set-cookie')).toBeNull()
  expect(
    (await visit(send, '/Promo', { 'User-Agent': 'Slack-ImgProxy (+https://api.slack.com/robots)' })).status,
  ).toBe(302)
  expect((await send(`${short}/Promo`, { method: 'HEAD', redirect: 'manual' })).status).toBe(302)
  expect((await visit(send, '/promo')).status).toBe(404)

  const rows = await db.prepare('SELECT * FROM short_link_visits ORDER BY id').all<Record<string, unknown>>()
  expect(rows.results.map((row) => Object.keys(row).sort())).toEqual([
    ['at', 'bot', 'browser', 'country', 'id', 'referrer_host', 'short_link_id'],
    ['at', 'bot', 'browser', 'country', 'id', 'referrer_host', 'short_link_id'],
  ])
  const { visits } = await publisher.call('list_short_link_visits', { code: 'Promo' })
  expect(visits).toEqual([
    {
      code: 'Promo',
      at: expect.any(Number),
      country: 'FR',
      referrerHost: 'www.linkedin.com',
      bot: false,
      browser: 'other',
    },
    { code: 'Promo', at: expect.any(Number), country: null, referrerHost: null, bot: true, browser: 'other' },
  ])
  const stats = await publisher.call('get_short_link_stats', { code: 'Promo', days: 7 })
  expect(stats).toMatchObject({ visits: 2, nonBotVisits: 1 })
  expect(stats.stats).toMatchObject({
    days: 7,
    visits: 2,
    nonBotVisits: 1,
    byDay: [{ day: new Date().toISOString().slice(0, 10), visits: 2, nonBotVisits: 1 }],
    byCountry: [
      { country: 'FR', visits: 1, nonBotVisits: 1 },
      { country: null, visits: 1, nonBotVisits: 0 },
    ],
    byReferrer: [
      { host: 'www.linkedin.com', visits: 1, nonBotVisits: 1 },
      { host: null, visits: 1, nonBotVisits: 0 },
    ],
  })

  const retargeted = await publisher.call('update_short_link', {
    code: 'Promo',
    target: 'https://example.org/',
  })
  expect(retargeted).toMatchObject({
    code: 'Promo',
    target: { type: 'url', url: 'https://example.org/' },
    visits: 2,
  })
  expect((await visit(send, '/Promo')).headers.get('location')).toBe('https://example.org/')
  expect(await publisher.call('delete_short_link', { code: 'Promo' })).toEqual({})
  expect(await db.prepare('SELECT COUNT(*) AS n FROM short_link_visits').first('n')).toBe(0)
  expect((await visit(send, '/Promo')).status).toBe(404)
  const audit = await db
    .prepare(
      "SELECT action, detail_json AS detail FROM audit_log WHERE action LIKE 'short.%' ORDER BY at, rowid",
    )
    .all<{ action: string; detail: string }>()
  expect(audit.results.map(({ action, detail }) => [action, JSON.parse(detail)])).toEqual([
    ['short.create', { code: 'Promo', url: 'https://example.com/landing?utm_source=a&keep=1#top' }],
    ['short.update', { code: 'Promo', url: 'https://example.org/' }],
    ['short.delete', { code: 'Promo', url: 'https://example.org/' }],
  ])
})

it('resolves share targets without storing keys and expires them with the share link', async () => {
  const send = withShort()
  const { call } = await bot(send)
  await call('publish', { slug: 'deck', mode: 'replace', files: [{ path: 'index.html', content: 'hi' }] })
  const share = await call('create_share_link', { slug: 'deck' })
  const key = new URL(share.url).pathname.split('/')[3]
  const created = await call('create_short_link', { target: share.url.slice(0, -1), code: 'deck' })
  expect(created.target).toEqual({ type: 'share', shareLinkId: share.id, slug: 'deck', active: true })
  // Spellings the read host receives as `/s/deck/<key>/` after Cloudflare normalization.
  for (const [code, target] of [
    ['encoded', `${read}/%73/%64eck/${key}/`],
    ['slashes', `${read}//s//deck//${key}`],
    ['spelled', `${read.replace('https:', 'http:')}./s/deck/${key}/`],
  ])
    expect((await call('create_short_link', { target, code })).target).toEqual(created.target)
  const stored = await db.prepare('SELECT * FROM short_links').all()
  expect(JSON.stringify(stored.results)).not.toContain(key)
  const audit = await db
    .prepare(
      "SELECT detail_json AS detail, artefact_id AS artefactId FROM audit_log WHERE action = 'short.create'",
    )
    .first<{ detail: string; artefactId: string }>()
  expect(JSON.stringify(await db.prepare('SELECT * FROM audit_log').all())).not.toContain(key)
  expect(audit?.artefactId).toEqual(expect.any(String))
  expect((await visit(send, '/deck?ref=mail')).headers.get('location')).toBe(`${share.url}?ref=mail`)
  const colleague = await bot(send, 'Short colleague')
  expect((await colleague.call('list_short_links')).shortLinks).toEqual([])
  expect((await colleague.call('list_short_link_visits')).visits).toEqual([])
  expect(await colleague.call('list_short_link_visits', { code: 'deck' })).toMatchObject({
    error: 'not_found',
  })
  expect(await colleague.call('get_short_link_stats', { code: 'deck' })).toMatchObject({ error: 'not_found' })
  expect(await colleague.call('delete_short_link', { code: 'deck' })).toMatchObject({ error: 'not_found' })
  expect(
    await colleague.call('update_short_link', { code: 'deck', target: 'https://example.com/' }),
  ).toMatchObject({ error: 'not_found' })
  expect(await colleague.call('create_short_link', { target: share.url })).toMatchObject({
    error: 'forbidden',
  })
  await colleague.call('create_short_link', { target: 'https://example.com/', code: 'external' })
  expect(await colleague.call('update_short_link', { code: 'external', target: share.url })).toMatchObject({
    error: 'forbidden',
  })

  await call('rename_artefact', { slug: 'deck', newSlug: 'deck-v2' })
  expect((await visit(send, '/deck')).headers.get('location')).toBe(`${read}/s/deck-v2/${key}/`)
  expect((await call('create_short_link', { target: share.url, code: 'old-slug' })).target.slug).toBe(
    'deck-v2',
  )

  await call('revoke_share_link', { id: share.id })
  const expired = await visit(send, '/deck', { Accept: 'text/html' })
  expect(expired.status).toBe(410)
  expect(expired.headers.get('content-type')).toContain('text/html')
  expect(await expired.text()).toContain('Link expired')
  expect((await call('get_short_link_stats', { code: 'deck' })).target).toEqual({
    type: 'share',
    shareLinkId: share.id,
    slug: 'deck-v2',
    active: false,
  })
  expect(await colleague.call('get_short_link_stats', { code: 'deck' })).toMatchObject({ error: 'not_found' })
  expect(await call('create_short_link', { target: share.url })).toMatchObject({ error: 'not_found' })
  expect(await call('update_short_link', { code: 'old-slug', target: share.url })).toMatchObject({
    error: 'not_found',
  })
  expect((await call('list_short_link_visits', {})).visits).toHaveLength(2)

  await db.prepare('DELETE FROM share_links WHERE id = ?').bind(share.id).run()
  expect((await call('get_short_link_stats', { code: 'deck' })).target).toEqual({
    type: 'share',
    shareLinkId: null,
    slug: null,
    active: false,
  })
  expect((await visit(send, '/deck', {}, 'FR')).status).toBe(410)
  expect(
    await colleague.call('update_short_link', { code: 'deck', target: 'https://example.com/' }),
  ).toMatchObject({
    target: { type: 'url' },
  })
})

it('recognizes share URLs when the read origin ends with a dot', async () => {
  const send = runtime({ SHORT_ORIGIN: short, READ_ORIGIN: `${read}.` })
  const { call } = await bot(send)
  await call('publish', { slug: 'deck', mode: 'replace', files: [{ path: 'index.html', content: 'hi' }] })
  const share = await call('create_share_link', { slug: 'deck' })
  expect(share.url.startsWith(`${read}./s/deck/`)).toBe(true)
  for (const target of [share.url, share.url.replace(`${read}.`, read)])
    expect((await call('create_short_link', { target })).target.shareLinkId).toBe(share.id)
})

it('validates codes and targets and lets a former viewer manage short links', async () => {
  const send = withShort()
  const publisher = await bot(send)
  const viewer = await bot(send, 'Internal legacy viewer')
  await db.prepare("UPDATE members SET role = 'viewer' WHERE id = ?").bind(viewer.id).run()
  const generated = await publisher.call('create_short_link', { target: 'https://example.com/a' })
  expect(generated.code).toMatch(/^[A-Za-z0-9]{7}$/)
  expect(
    await publisher.call('create_short_link', { target: 'https://example.com/', code: generated.code }),
  ).toMatchObject({
    error: 'conflict',
  })
  for (const code of ['favicon.ico', 'Robots.TXT', '-x', 'a/b', 'é'])
    expect(await publisher.call('create_short_link', { target: 'https://example.com/', code })).toMatchObject(
      {
        error: 'invalid_input',
      },
    )
  for (const target of [
    'ftp://example.com/',
    'https://user:secret@example.com/',
    `${short}/x`,
    `${read}/s/deck/key/extra`,
    `${read}/s/deck/key/?q=1`,
    'not a url',
  ])
    expect(await publisher.call('create_short_link', { target })).toMatchObject({ error: 'invalid_input' })
  expect(
    await publisher.call('create_short_link', { target: `${read}/s/deck/${'k'.repeat(22)}/` }),
  ).toMatchObject({
    error: 'not_found',
  })
  expect(
    await publisher.call('update_short_link', { code: 'missing', target: 'https://example.com/' }),
  ).toMatchObject({
    error: 'not_found',
  })
  expect(await publisher.call('delete_short_link', { code: 'missing' })).toMatchObject({ error: 'not_found' })
  expect(await publisher.call('get_short_link_stats', { code: 'missing' })).toMatchObject({
    error: 'not_found',
  })
  expect(await publisher.call('list_short_link_visits', { code: 'missing' })).toMatchObject({
    error: 'not_found',
  })
  expect(await publisher.call('get_short_link_stats', { code: generated.code, days: 366 })).toMatchObject({
    error: 'invalid_input',
  })

  expect((await viewer.call('list_short_links')).shortLinks).toHaveLength(1)
  expect(await viewer.call('get_short_link_stats', { code: generated.code })).toMatchObject({
    code: generated.code,
  })
  for (const [name, args] of [
    ['create_short_link', { target: 'https://example.com/' }],
    ['update_short_link', { code: generated.code, target: 'https://example.com/' }],
    ['delete_short_link', { code: generated.code }],
  ] as const)
    expect(await viewer.call(name, args)).not.toHaveProperty('error')
})

it('pages short links and visits with cursors bound to their filters', async () => {
  const send = withShort()
  const { id, call } = await bot(send)
  await db.batch(
    Array.from({ length: 51 }, (_, index) =>
      db
        .prepare(`INSERT INTO short_links (id, code, target_url, created_by, created_at, updated_by, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, ?4, 1)`)
        .bind(crypto.randomUUID(), `c${String(index).padStart(2, '0')}`, `https://example.com/${index}`, id),
    ),
  )
  const first = await call('list_short_links')
  expect(first.shortLinks).toHaveLength(50)
  expect(first.shortLinks[0]).not.toHaveProperty('id')
  expect(
    (await call('list_short_links', { cursor: first.nextCursor })).shortLinks.map(
      (link: { code: string }) => link.code,
    ),
  ).toEqual(['c50'])
  expect(await call('list_short_links', { cursor: first.nextCursor, query: 'c1' })).toMatchObject({
    error: 'invalid_input',
  })
  expect((await call('list_short_links', { query: 'EXAMPLE.COM/5' })).shortLinks).toHaveLength(2)

  const linkId = await db.prepare("SELECT id FROM short_links WHERE code = 'c00'").first<string>('id')
  await db.batch(
    Array.from({ length: 501 }, (_, index) =>
      db
        .prepare(`INSERT INTO short_link_visits (short_link_id, at, country, referrer_host, bot, browser)
          VALUES (?, ?, NULL, NULL, 0, 'chrome')`)
        .bind(linkId, 1_000 + index),
    ),
  )
  const page = await call('list_short_link_visits', { since: 1_000 })
  expect(page.visits).toHaveLength(500)
  expect(page.visits[0]).toEqual({
    code: 'c00',
    at: 1_000,
    country: null,
    referrerHost: null,
    bot: false,
    browser: 'chrome',
  })
  expect((await call('list_short_link_visits', { since: 1_000, cursor: page.nextCursor })).visits).toEqual([
    expect.objectContaining({ at: 1_500 }),
  ])
  expect(await call('list_short_link_visits', { cursor: page.nextCursor })).toMatchObject({
    error: 'invalid_input',
  })
  expect((await call('list_short_link_visits', { code: 'c00', since: 1_499 })).visits).toHaveLength(2)
})

it('serves branding and 404 cards on the short host', async () => {
  const send = withShort()
  expect((await send(`${short}/favicon.svg`)).status).toBe(200)
  expect((await send(`${short}/favicon.ico`)).status).toBe(200)
  for (const [path, init] of [
    ['/', {}],
    ['/a/b', {}],
    ['/Promo', { method: 'POST' }],
  ] as const) {
    const response = await send(`${short}${path}`, init)
    expect(response.status).toBe(404)
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  }
  const french = await send(`${short}/missing`, { headers: { 'Accept-Language': 'fr' } })
  expect(await french.text()).toContain('Lien introuvable')
  expect((await send(`${short}/missing`, { method: 'HEAD' })).body).toBeNull()
})

it('classifies visits without keeping the user agent', () => {
  const request = (agent: string | null, init: RequestInit & { cf?: object } = {}) =>
    new Request(short, { ...init, headers: agent === null ? {} : { 'User-Agent': agent, ...init.headers } })
  const browsers = {
    edge: `${chrome} Edg/130.0.0.0`,
    opera: `${chrome} OPR/115.0.0.0`,
    samsung:
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36',
    firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
    chrome,
    safari: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    other: linkedInApp,
  }
  for (const [browser, agent] of Object.entries(browsers))
    expect(classifyVisit(request(agent))).toMatchObject({ browser, bot: false })
  for (const agent of [
    null,
    ' ',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'LinkedInBot/1.0 (compatible; Mozilla/5.0)',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'Slack-ImgProxy (+https://api.slack.com/robots)',
    'WhatsApp/2.23.20.0',
    'facebookexternalhit/1.1',
    'Twitterbot/1.0',
    'curl/8.5.0',
  ])
    expect(classifyVisit(request(agent)).bot).toBe(true)
  expect(classifyVisit(request(chrome, { cf: { country: 'XX' } } as RequestInit)).country).toBeNull()
  expect(classifyVisit(request(chrome, { cf: { country: 'T1' } } as RequestInit)).country).toBe('T1')
  expect(
    classifyVisit(request(chrome, { headers: { Referer: 'android-app://com.linkedin.android/' } }))
      .referrerHost,
  ).toBeNull()
})
