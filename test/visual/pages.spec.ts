import { once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { expect } from '@playwright/test'
import { test } from './fixture'
import { base, exportPages, output, slugs } from './pages-export'
import { noOverflow } from './theme-checks'

const files = [
  'index.html',
  'style.css',
  'logo.svg',
  'favicon.svg',
  'LICENSE',
  'NOTICE.txt',
  ...slugs.flatMap((slug) => [`${slug}/index.html`, `${slug}/og.jpg`]),
]
const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
}
const titles = ['After dusk: a shore walk', 'Tide log: seven mornings', 'A field guide to rock pools']

test.use({ locale: 'en-US' })

test('exported public gallery is interactive at the Pages base path', async ({ page, forge }) => {
  forge.mode('default')
  await forge.demo('showcase')
  await exportPages(page)

  const allowed = new Set(files)
  const entries = await readdir(output, { recursive: true, withFileTypes: true })
  expect(
    entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) => resolve(entry.parentPath, entry.name))
      .sort(),
  ).toEqual(files.map((name) => resolve(output, name)).sort())
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const name = path === base ? 'index.html' : path.startsWith(base) ? path.slice(base.length) : ''
    if (!allowed.has(name)) {
      response.writeHead(404).end()
      return
    }
    try {
      const body = await readFile(resolve(output, name))
      response
        .writeHead(200, { 'content-type': types[name.split('.').pop() ?? ''] ?? 'text/plain' })
        .end(body)
    } catch {
      response.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected local Pages listener')
  const origin = `http://pages.test:${address.port}`
  const unexpected: string[] = []
  const failed: string[] = []
  page.on('response', (response) => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`)
  })
  await page.context().unrouteAll()
  await page.context().route('**/*', (route) => {
    const url = route.request().url()
    if (new URL(url).origin === origin) return route.continue()
    unexpected.push(url)
    return route.abort()
  })
  try {
    await page.goto(`${origin}${base}`)
    const cards = page.locator('.forge-gallery__item')
    const visibleTitles = page.locator('.forge-gallery__item:visible .forge-gallery__title')
    const views = page.locator('.forge-views a')
    const query = page.locator('#public-query')
    const filter = page.locator('.forge-tag-filter')
    const count = page.locator('.forge-public-count')
    await expect(visibleTitles).toHaveText(titles)
    await expect(count).toHaveText('3 documents')
    await expect(page.getByText('Read-only demo').first()).toBeVisible()
    await expect(page.getByRole('link', { name: 'View Forge on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/unkillablecompanies/unkill-forge',
    )
    await expect(
      page.locator('.forge-language-switch, a[href*="manage.forge"], a[href*="/login"]'),
    ).toHaveCount(0)
    for (const image of await page.locator('.forge-gallery__preview').all()) {
      await image.scrollIntoViewIfNeeded()
      await image.evaluate((img: HTMLImageElement) => img.decode())
      expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true)
    }
    await views.last().click()
    await expect(page.locator('.forge-gallery--list')).toBeVisible()
    await expect(views.last()).toHaveAttribute('aria-current', 'page')
    await query.fill('seven mornings')
    await expect(visibleTitles).toHaveText([titles[1]])
    await expect(count).toHaveText('1 of 3 documents')
    await page.reload()
    await expect(page.locator('.forge-gallery--list')).toBeVisible()
    await expect(visibleTitles).toHaveText([titles[1]])
    await query.fill('')
    await filter.selectOption('guide')
    await expect(visibleTitles).toHaveText([titles[2]])
    await query.fill('dusk')
    await expect(visibleTitles).toHaveCount(0)
    await expect(page.locator('.forge-empty')).toBeVisible()
    await expect(count).toHaveText('0 of 3 documents')
    await page.getByRole('button', { name: 'Clear' }).click()
    await expect(visibleTitles).toHaveText(titles)
    await expect(page.locator('.forge-empty')).toBeHidden()
    await expect(page.locator('.forge-gallery--list')).toBeVisible()
    await views.first().click()
    await expect(page.locator('.forge-gallery--list')).toHaveCount(0)
    await noOverflow(page)
    for (const [index, slug] of slugs.entries()) {
      await cards.nth(index).locator('a').click()
      await expect(page).toHaveURL(`${origin}${base}${slug}/index.html`)
      await expect(page).toHaveTitle(titles[index])
      await expect(page.locator('h1').first()).toBeVisible()
      await noOverflow(page)
      await page.goBack()
    }
    expect(unexpected).toEqual([])
    expect(failed).toEqual([])
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
