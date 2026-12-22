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
  // The page, its framed document and the one stylesheet that names no opening.
  expect(await lookups()).toBe(3)

  await forge.publish('field-guide', '', 1)
  const recent = await page.context().newPage()
  await recent.goto(guide)
  await expect(recent).toHaveURL(pinned())
  await expect(recent.locator('body')).toHaveAttribute('data-module', 'r2')
  await expect(recent.frameLocator('iframe').locator('p')).toHaveText('framed r2')
  // Just after a publication, a file that names no opening could reach a page at the old revision.
  expect(await styles(recent)).toEqual(['r2', 'r2', 'r2', ''])
  expect(await lookups()).toBe(6)

  await forge.withdraw('field-guide')
  for (const url of ['late.txt', '/a/field-guide/late.txt']) {
    expect(await late(page, url)).toBe('r1')
    expect(await late(recent, url)).toBe('r2')
  }
  expect(await lookups()).toBe(6)

  // The same address in another tab, a reload, another page, then back.
  const copy = await page.context().newPage()
  expect((await copy.goto(page.url()))?.status()).toBe(404)
  expect((await recent.reload())?.status()).toBe(404)
  await page.getByRole('link', { name: 'Second page' }).click()
  await expect(page.locator('.forge-panel--error')).toBeVisible()
  await expect(page).toHaveURL(pinned('page\\.html'))
  expect(await lookups()).toBe(9)
  await copy.close()
  await recent.close()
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
