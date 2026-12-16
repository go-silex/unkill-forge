import { env } from 'cloudflare:test'
import { afterEach, expect, it, vi } from 'vitest'
import { absoluteTime, time } from '../src/dates'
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
afterEach(() => {
  vi.useRealTimers()
})

const { DB: db } = env as typeof env & { DB: D1Database }
const members = '/admin/members'
const bots = '/admin/bots'
const zone = { locale: 'en', timeZone: 'UTC' } as const
const minute = 60_000
const freshness = (provider.revalidateAfterMinutes + 1) * minute

async function page(browser: Browser, path: string) {
  const response = await browser.request(path)
  expect(response.status).toBe(200)
  return response.text()
}

/** The cell under `heading` in the only table row that contains `name`. */
function cell(document: string, name: string, heading: string) {
  const table = Array.from(document.matchAll(/<table\b.*?<\/table>/gs), ([markup]) => markup).filter(
    (markup) => markup.includes(name),
  )
  expect(table).toHaveLength(1)
  const headings = Array.from(table[0].matchAll(/<th\b[^>]*>(.*?)<\/th>/g), ([, text]) => text)
  expect(headings).toContain(heading)
  const rows = Array.from(table[0].matchAll(/<tr><td(?:\s|>).*?<\/tr>/gs), ([row]) => row).filter((row) =>
    row.includes(name),
  )
  expect(rows).toHaveLength(1)
  const cells = Array.from(rows[0].matchAll(/<td\b[^>]*>(.*?)<\/td>/gs), ([, contents]) => contents)
  expect(cells).toHaveLength(headings.length)
  return { value: cells[headings.indexOf(heading)], row: rows[0] }
}

async function botCredential(owner: Browser, id: string, name: string) {
  const response = await owner.post(`${bots}?bot=${id}`, {
    action: 'token',
    id,
    name,
    ...(await botTokenContext(id)),
  })
  expect(response.status).toBe(303)
  const notice = await owner.request(location(response), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]{43})<\/code>/.exec(await notice.text())?.[1]
  if (!token) throw new Error('Expected a one-use robot credential')
  return token
}

it('shows each member’s latest sign-in or revalidation, none before a first sign-in, and a robot’s latest token use', async () => {
  const start = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, { userinfo: { name: 'Alice Example' } })
  await db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
      VALUES (?, 'human', 'Never Example', 'publisher', 'active', ?)`)
    .bind(crypto.randomUUID(), start)
    .run()
  const reader = { userinfo: { name: 'Reader Example' } }
  const lastSignIn = async (name: string) =>
    cell(await page(owner, members), `<strong dir="auto">${name}</strong>`, 'Last sign-in')
  async function expectSignIn(at: number) {
    const rendered = String(time(zone, at))
    expect(rendered).toContain(`datetime="${new Date(at).toISOString()}" title="${absoluteTime(zone, at)}"`)
    const { value, row } = await lastSignIn('Reader Example')
    expect(value).toBe(rendered)
    expect(row).toContain(`<strong>Last sign-in: </strong>${rendered}</span>`)
  }

  const never = await lastSignIn('Never Example')
  expect(never.value).toBe('—')
  expect(never.row).not.toContain('Last sign-in')

  const firstSignIn = start + minute
  vi.setSystemTime(firstSignIn)
  const browser = await idp.signedIn(send, 'reader', reader)
  await expectSignIn(firstSignIn)

  const revalidation = firstSignIn + freshness
  vi.setSystemTime(revalidation)
  expect((await idp.revalidate(owner, admin, { userinfo: { name: 'Alice Example' } })).status).toBe(302)
  expect((await idp.revalidate(browser, 'reader', reader)).status).toBe(302)
  await expectSignIn(revalidation)

  const nextSignIn = revalidation + minute
  vi.setSystemTime(nextSignIn)
  await idp.signedIn(send, 'reader', reader)
  await expectSignIn(nextSignIn)

  expect((await owner.post(bots, { action: 'create', name: 'Build robot' })).status).toBe(303)
  const botId = await createdBotId('Build robot')
  const ci = await botCredential(owner, botId, 'CI runner')
  const nightly = await botCredential(owner, botId, 'Nightly worker')
  const lastUse = async () => cell(await page(owner, bots), 'Build robot</a>', 'Last used').value
  expect(await lastUse()).toBe('Never used')
  for (const [token, at] of [
    [ci, nextSignIn + minute],
    [nightly, nextSignIn + 2 * minute],
    [ci, nextSignIn + 3 * minute],
  ] as const) {
    vi.setSystemTime(at)
    await whoami(send, token)
    expect(await lastUse()).toBe(String(time(zone, at)))
  }
})
