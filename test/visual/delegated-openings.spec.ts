import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'

const guide = `${read}/a/field-guide/`
const pinned = (path = '') =>
  new RegExp(`^${read.replaceAll('.', '\\.')}/a~\\d{13}\\.[^/]+/field-guide/${path}$`)

const styles = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return ['relative', 'imported', 'absolute', 'aliased', 'tokens', 'unbound'].map((name) =>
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
  expect(await styles(page)).toEqual(['r1', 'r1', 'r1', 'r1', 'r1', 'r1'])

  await forge.publish('field-guide', '', 1)
  const recent = await page.context().newPage()
  await recent.goto(guide)
  await expect(recent).toHaveURL(pinned())
  await expect(recent.locator('body')).toHaveAttribute('data-module', 'r2')
  await expect(recent.frameLocator('iframe').locator('p')).toHaveText('framed r2')
  // Just after a publication, a file that names no opening could reach a page at the old revision.
  expect(await styles(recent)).toEqual(['r2', 'r2', 'r2', 'r2', 'r2', ''])
  for (const url of ['late.txt', '/a/field-guide/late.txt']) {
    expect(await late(page, url)).toBe('r1')
    expect(await late(recent, url)).toBe('r2')
  }

  // The older tab is reloaded beside the other: it moves to the head, and both still finish.
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-module', 'r2')
  for (const tab of [page, recent])
    for (const url of ['late.txt', '/a/field-guide/late.txt']) expect(await late(tab, url)).toBe('r2')

  // Every open tab and frame finishes after a withdrawal, without another lookup.
  await forge.withdraw('field-guide')
  const before = await lookups()
  for (const tab of [page, recent])
    for (const url of ['late.txt', '/a/field-guide/late.txt']) expect(await late(tab, url)).toBe('r2')
  expect(await recent.frames()[1].evaluate(async () => (await fetch('late.txt')).text())).toBe('r2')
  expect(await lookups()).toBe(before)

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

test('another tab of the session reads an opening after a withdrawal, but opens nothing', async ({
  page,
  forge,
}) => {
  await forge.demo('delegated-opening')
  forge.mode('delegated')
  await page.goto(`${guide}page.html`)
  await expect(page).toHaveURL(pinned('page\\.html'))
  const address = new URL('late.txt', page.url()).href
  const other = await page.context().newPage()
  await other.goto(`${guide}framed.html`)
  await forge.publish('field-guide', '', 1)
  await forge.withdraw('field-guide')

  const before = await forge.tool('lookups', {})
  // The first page never asked for this file.
  expect(await late(other, address)).toBe('r1')
  expect(await forge.tool('lookups', {})).toBe(before)
  expect((await other.goto(page.url()))?.status()).toBe(404)
  await other.goBack()
  await expect(other.locator('.forge-panel--error')).toBeVisible()
})

for (const metadata of [true, false])
  test(`notes follow the revision each frame shows${metadata ? '' : ' without Fetch Metadata'}`, async ({
    page,
    forge,
  }) => {
    await forge.demo('delegated-opening')
    forge.mode('delegated', { metadata })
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
