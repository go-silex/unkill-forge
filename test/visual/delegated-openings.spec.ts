import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'

const guide = `${read}/a/field-guide/`
const pinned = (path = '') =>
  new RegExp(`^${read.replaceAll('.', '\\.')}/a~\\d{13}\\.[^/]+/field-guide/${path}$`)

const styles = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return ['relative', 'imported', 'absolute', 'unbound'].map((name) =>
      style.getPropertyValue(`--${name}`).replaceAll('"', '').trim(),
    )
  })
const late = (page: Page, url: string) =>
  page.evaluate(async (address) => {
    const response = await fetch(address)
    return response.ok ? response.text() : response.status
  }, url)

test('each tab finishes its own revision, and every navigation decides again', async ({ page, forge }) => {
  await forge.demo('delegated-opening')
  forge.mode('delegated')
  const lookups = () => forge.tool('lookups', {})

  await page.goto(guide)
  await expect(page).toHaveURL(pinned())
  await expect(page.locator('body')).toHaveAttribute('data-module', 'r1')
  await expect(page.frameLocator('iframe').locator('p')).toHaveText('framed r1')
  expect(await styles(page)).toEqual(['r1', 'r1', 'r1', 'r1'])

  await forge.publish('field-guide', '', 1)
  const recent = await page.context().newPage()
  await recent.goto(guide)
  await expect(recent).toHaveURL(pinned())
  await expect(recent.locator('body')).toHaveAttribute('data-module', 'r2')
  await expect(recent.frameLocator('iframe').locator('p')).toHaveText('framed r2')
  // Just after a publication, a file that names no opening could reach a page at the old revision.
  expect(await styles(recent)).toEqual(['r2', 'r2', 'r2', ''])
  for (const url of ['late.txt', '/a/field-guide/late.txt']) {
    expect(await late(page, url)).toBe('r1')
    expect(await late(recent, url)).toBe('r2')
  }

  // The older tab is reloaded beside the other: it moves to the head, and both still finish.
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-module', 'r2')
  for (const tab of [page, recent])
    for (const url of ['late.txt', '/a/field-guide/late.txt']) expect(await late(tab, url)).toBe('r2')

  // Only the document loaded last, here a framed one, finishes after a withdrawal.
  const framed = recent.frames()[1]
  await framed.goto(framed.url())
  await forge.withdraw('field-guide')
  const before = await lookups()
  expect(await framed.evaluate(async () => (await fetch('late.txt')).text())).toBe('r2')
  expect(await lookups()).toBe(before)
  for (const tab of [page, recent]) expect(await late(tab, 'late.txt')).toBe(404)

  // The same address in another tab, a reload, another page, then back.
  const copy = await page.context().newPage()
  expect((await copy.goto(page.url()))?.status()).toBe(404)
  expect((await recent.reload())?.status()).toBe(404)
  await page.getByRole('link', { name: 'Second page' }).click()
  await expect(page.locator('.forge-panel--error')).toBeVisible()
  await expect(page).toHaveURL(pinned('page\\.html'))
  await copy.close()
  await recent.close()
})

test('a page that knows an address reads nothing with it after a withdrawal', async ({ page, forge }) => {
  await forge.demo('delegated-opening')
  forge.mode('delegated')
  const status = (address: string) =>
    page.evaluate(async (url) => (await fetch(url)).status, address).catch(() => 0)
  // The framed document would be the last one loaded; this page has no frame.
  await page.goto(`${guide}page.html`)
  await expect(page).toHaveURL(pinned('page\\.html'))
  const address = new URL('late.txt', page.url()).href

  // Another page of this origin, reached with or without a referrer, then by history.
  await page.goto(`${guide}framed.html`)
  const other = page.url()
  await forge.withdraw('field-guide')
  expect(await status(address)).toBe(404)
  // It still finishes its own.
  expect(await status(new URL('late.txt', other).href)).toBe(200)
  await page.goBack()
  await expect(page.locator('.forge-panel--error')).toBeVisible()
})

test('notes follow the revision each frame shows after a publication', async ({ page, forge }) => {
  await forge.demo('delegated-opening')
  forge.mode('delegated')
  const second = (tab: Page) =>
    tab.frameLocator('#forge-room-guest').frameLocator('#forge-guest-artefact').getByRole('link', {
      name: 'Second page',
    })
  const notes = (revision: number) =>
    page.waitForRequest((request) => request.url().endsWith(`notes?revision=${revision}`))
  await page.goto(`${manage}/view/field-guide?mode=presenter`)
  await expect(second(page)).toBeVisible()
  await forge.publish('field-guide', '', 1)
  const presented = notes(2)
  await second(page).press('Enter')
  await presented

  const opened = page.waitForEvent('popup')
  await page.locator('#forge-presenter-open').click()
  const audience = await opened
  await expect(second(audience)).toBeVisible()
  await forge.publish('field-guide', '', 2)
  const shown = notes(3)
  await second(audience).click()
  await shown
})

test('the reading room shows one revision and follows its document', async ({ page, forge }, testInfo) => {
  await forge.demo('delegated-opening')
  forge.mode('delegated')
  await page.goto(`${manage}/view/field-guide`)
  const status = page.locator('#forge-room-status')
  await expect(status).toHaveAttribute('data-state', 'ready')
  const document = page.frameLocator('#forge-room-guest').frameLocator('#forge-guest-artefact')
  await expect(document.locator('h1')).toHaveText('Field guide r1')
  await page.screenshot({ path: testInfo.outputPath('room.png'), fullPage: true })

  await document.getByRole('link', { name: 'Second page' }).click()
  await expect(document.locator('h1')).toHaveText('Second r1')
  await expect(status).toHaveAttribute('data-state', 'ready')

  await page.goto(`${manage}/view/field-guide?mode=presenter`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(document.locator('h1')).toHaveText('Field guide r1')

  await forge.withdraw('field-guide')
  // The handoff's own page answers first; what counts is where the reader ends.
  await page.goto(`${manage}/view/field-guide`)
  await expect(page.getByText(/^(?:Error|Erreur) 404$/)).toBeVisible()
  await expect(page.locator('#forge-room-guest')).toHaveCount(0)
})
