import { env } from 'cloudflare:test'
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import {
  admin,
  type Browser,
  botTokenContext,
  createdBotId,
  flashNavigation,
  location,
  provider,
  runtime,
  setupStorage,
  whoami,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB: db } = env as typeof env & { DB: D1Database }
const bots = '/admin/bots'
const tokenPattern = /<code>(fgt_[A-Za-z0-9_-]{43})<\/code>/

// D1 as configured, except that statements matching `failing` lose their table when they run.
function outage(failing: (sql: string) => boolean) {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) =>
          target.prepare(failing(sql) ? sql.replace(/\b(members|ui_flashes)\b/g, '$1_outage') : sql)
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

async function createBot(owner: Browser, name: string) {
  expect((await owner.post(bots, { action: 'create', name })).status).toBe(303)
  return createdBotId(name)
}

async function mint(owner: Browser, id: string) {
  const response = await owner.post(bots, {
    action: 'token',
    id,
    name: 'Flash test token',
    ...(await botTokenContext(id)),
  })
  expect(response.status).toBe(303)
  const destination = location(response)
  expect(destination.pathname).toBe(bots)
  expect(destination.searchParams.get('bot')).toBe(id)
  expect(destination.searchParams.get('flash-id')).toMatch(/^[0-9a-f-]{36}$/)
  expect(destination.href).not.toContain('fgt_')
  expect(await response.text()).not.toContain('fgt_')
  return destination
}

it('keeps the continuation unconsumed without a document navigation or the issuing session', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const otherSession = await idp.signedIn(send, admin)
  const name = 'Flash owner $&'
  const id = await createBot(owner, name)
  const url = await mint(owner, id)

  for (const headers of [
    undefined,
    { ...flashNavigation, 'Sec-Fetch-Mode': 'cors' },
    { ...flashNavigation, 'Sec-Fetch-Dest': 'empty' },
  ]) {
    const response = await owner.request(url, { headers })
    expect(response.status).toBe(200)
    expect(await response.text()).not.toMatch(tokenPattern)
  }
  expect(await (await otherSession.request(url, { headers: flashNavigation })).text()).not.toMatch(
    tokenPattern,
  )

  const response = await owner.request(url, { headers: flashNavigation })
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
  const html = await response.text()
  const token = tokenPattern.exec(html)?.[1]
  if (!token) throw new Error('Expected a one-time bot token')
  expect(html).toContain('API token created for Flash owner $&amp;.')
  expect(html).toMatch(
    /<aside[^>]*data-secret-flash[^>]*>[\s\S]*<p class="forge-secret"><code>fgt_[^<]+<\/code><button[^>]*data-copy=""[^>]*hidden="">Copy<\/button>/,
  )
  const script = /<script>([^<]+)<\/script>/.exec(html)?.[1]
  if (!script) throw new Error('Expected the one-time secret cleanup script')
  expect(script).toContain('pageshow')
  expect(script).toContain('e.persisted')
  const hash = createHash('sha256').update(script).digest('base64')
  expect(response.headers.get('Content-Security-Policy')).toContain(`'sha256-${hash}'`)
  expect(await whoami(send, token)).toMatchObject({ id, name })
  expect(await (await owner.request(url, { headers: flashNavigation })).text()).not.toMatch(tokenPattern)
})

it('displays the flash once after a cross-site silent OIDC revalidation redirect', async () => {
  const send = runtime()
  const idp = mockProvider()
  vi.useFakeTimers({ toFake: ['Date'] })
  const signedInAt = Date.now()
  const owner = await idp.signedIn(send, admin)
  const id = await createBot(owner, 'Revalidated bot')
  const deadline = signedInAt + provider.revalidateAfterMinutes * 60_000
  vi.setSystemTime(deadline - 1_000)
  const destination = await mint(owner, id)
  vi.setSystemTime(deadline + 1_000)

  const challenge = await owner.request(destination, { headers: flashNavigation })
  expect(challenge.status).toBe(302)
  const authorization = location(challenge)
  expect(authorization.searchParams.get('prompt')).toBe('none')
  expect(authorization.href).not.toContain('flash-id')
  const headers = { ...flashNavigation, 'Sec-Fetch-Site': 'cross-site' }
  const callback = await owner.request(await idp.issue(authorization, admin), { headers })
  expect(callback.status).toBe(302)
  expect(location(callback).href).toBe(destination.href)
  const page = await owner.request(location(callback), { headers })
  expect(page.status).toBe(200)
  expect(page.headers.get('Referrer-Policy')).toBe('same-origin')
  const token = tokenPattern.exec(await page.text())?.[1]
  if (!token) throw new Error('Expected the same flash after revalidation')
  expect(await whoami(send, token)).toMatchObject({ id })
  expect(await (await owner.request(destination, { headers })).text()).not.toMatch(tokenPattern)
})

it('isolates simultaneous bot flashes and rejects another bot or extra query parameters', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const a = await createBot(owner, 'Bot A')
  const b = await createBot(owner, 'Bot B')
  const aUrl = await mint(owner, a)
  const bUrl = await mint(owner, b)
  const aFlash = aUrl.searchParams.get('flash-id')
  if (!aFlash) throw new Error('Expected a flash ID')
  expect(aFlash).not.toBe(bUrl.searchParams.get('flash-id'))

  const wrongBot = new URL(bUrl)
  wrongBot.searchParams.set('flash-id', aFlash)
  const extraQuery = new URL(aUrl)
  extraQuery.searchParams.set('irrelevant', 'true')
  for (const url of [wrongBot, extraQuery]) {
    const response = await owner.request(url, { headers: flashNavigation })
    expect(response.status).toBe(200)
    expect(await response.text()).not.toMatch(tokenPattern)
  }

  for (const [url, id] of [
    [aUrl, a],
    [bUrl, b],
  ] as const) {
    const response = await owner.request(url, { headers: flashNavigation })
    const token = tokenPattern.exec(await response.text())?.[1]
    if (!token) throw new Error('Expected an independent bot token')
    expect(await whoami(send, token)).toMatchObject({ id })
    expect(await (await owner.request(url, { headers: flashNavigation })).text()).not.toMatch(tokenPattern)
  }
})

it('shows a bot token once, without the pending-members badge, when the badge query fails', async () => {
  let failing = false
  const noAutoJoin = JSON.stringify([{ ...provider, autoJoin: false }])
  const failingBadge = outage((sql) => failing && sql.includes("status = 'pending') AS pending"))
  const send = runtime({ DB: failingBadge, AUTH_PROVIDERS: noAutoJoin })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  await idp.signedIn(send, 'pending-user')
  const id = await createBot(owner, 'Badge outage bot')
  const url = await mint(owner, id)
  expect(await (await owner.request(bots)).text()).toContain('forge-nav__pending')
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  failing = true
  try {
    const response = await owner.request(url, { headers: flashNavigation })
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).not.toContain('forge-nav__pending')
    const token = tokenPattern.exec(html)?.[1]
    if (!token) throw new Error('Expected the one-time bot token without the badge')
    expect(await (await owner.request(url, { headers: flashNavigation })).text()).not.toMatch(tokenPattern)
    expect(errors).toHaveBeenCalledWith('Forge pending-members badge unavailable', expect.any(String))
    expect(JSON.stringify(errors.mock.calls)).not.toContain(token)
  } finally {
    failing = false
    errors.mockRestore()
  }
  const count = db.prepare('SELECT COUNT(*) AS count FROM api_tokens WHERE member_id = ?').bind(id)
  expect(await count.first('count')).toBe(1)
})

it('reports a created token as recorded, without its secret, when its notice cannot be stored', async () => {
  let failing = false
  const send = runtime({ DB: outage((sql) => failing && sql.includes('INSERT INTO ui_flashes')) })
  const owner = await mockProvider().signedIn(send, admin)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  failing = true
  try {
    const response = await owner.post('/tokens', { action: 'create', name: 'Notice outage token' })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const html = await response.text()
    expect(html).toContain('Action recorded')
    expect(html).toContain('<a class="forge-page-link" href="/tokens">')
    expect(html).not.toContain('fgt_')
    expect(html).not.toContain('value="create"')
    expect(html).not.toContain('Try again')
    expect(errors).toHaveBeenCalledWith('Forge notice unavailable', expect.any(String))
    expect(JSON.stringify(errors.mock.calls)).not.toContain('fgt_')
    // A refused action changes nothing, so it keeps the 503 and can simply be retried.
    const refused = await owner.post('/tokens', { action: 'revoke', id: crypto.randomUUID() })
    expect(refused.status).toBe(503)
  } finally {
    failing = false
    errors.mockRestore()
  }
  const count = db
    .prepare('SELECT COUNT(*) AS count FROM api_tokens WHERE name = ?')
    .bind('Notice outage token')
  expect(await count.first('count')).toBe(1)
})

it('links a recorded short link to the links list when its notice cannot be stored', async () => {
  let failing = false
  const DB = outage((sql) => failing && sql.includes('INSERT INTO ui_flashes'))
  const send = runtime({ DB, SHORT_ORIGIN: 'https://short.forge.example' })
  const owner = await mockProvider().signedIn(send, admin)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  failing = true
  try {
    const create = { action: 'create', code: 'outage', target: 'https://example.com/' }
    const response = await owner.post('/links', create)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('<a class="forge-page-link" href="/links">')
  } finally {
    failing = false
    errors.mockRestore()
  }
})
