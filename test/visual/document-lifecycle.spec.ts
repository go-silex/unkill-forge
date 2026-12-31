import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

const room = `${manage}/view/garden-plan`
const details = (page: Page) => page.locator('#forge-room-panel-details')
const family = (page: Page) => details(page).locator('form', { has: page.locator('[name="family"]') })
const sheet = (page: Page) => page.locator('.forge-sheet:visible')
// The button that opens the confirmation, not the one inside it.
const archive = (page: Page) => details(page).getByRole('button', { name: /^Archive[r]?$/ })
const bringBack = (page: Page) => page.locator('.forge-room > .forge-notice button[value="unarchive"]')
const settings = (page: Page) =>
  details(page)
    .locator('details', { has: page.locator('input[name="tags"]') })
    .locator('summary')
    .first()

test('a document is classified, shared and archived from its Details panel with the keyboard', async ({
  page,
  forge,
}, info) => {
  forge.mode('facets')
  await forge.demo('facets')
  await forge.publish('garden-plan', '<h1>Garden plan</h1>', 0)
  await forge.tool('set_artefact_tags', { slug: 'garden-plan', tags: ['draft'] })
  await forge.tool('set_visibility', { slug: 'garden-plan', visibility: 'public' })
  await page.goto(`${room}?panel=details`)
  await noOverflow(page)
  await family(page).first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('fields.png') })

  const added = family(page).first().locator('input[name="added"]')
  await focused(added, page)
  await page.keyboard.type('orchard')
  await page.keyboard.press('Enter')
  await expect(details(page).locator('.forge-notice[role="status"]')).toBeVisible()
  await expect(family(page).first().locator('select')).toHaveValue('orchard')

  const history = details(page)
    .locator('details', { has: page.locator('.forge-version p time') })
    .last()
  await focused(history.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(history.locator('li').first()).toBeVisible()
  await noOverflow(page)
  await history.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('history.png') })

  await settings(page).press('Enter')
  await archive(page).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('archive.png') })
  await archive(page).press('Enter')
  await expect(sheet(page)).toBeVisible()
  await page.screenshot({ path: info.outputPath('confirm.png') })
  await sheet(page).locator('button[value="archive"]').press('Enter')
  await expect(bringBack(page)).toBeVisible()
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('archived.png') })

  await page.goto(`${manage}/artefacts?archived=1`)
  await expect(page.locator('main a[href="/view/garden-plan"]').first()).toBeVisible()
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('filter.png') })
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('a document is classified, archived and brought back', async ({ page, forge }, info) => {
    forge.mode('facets')
    await forge.publish('garden-plan', '<h1>Garden plan</h1>', 0)
    await page.goto(`${room}?panel=details`)
    // The first visit hands the session over to the read host, which takes a click without JavaScript.
    await page.getByRole('button').click()
    await family(page).first().locator('input[name="added"]').fill('orchard')
    await family(page).first().locator('button').click()
    await expect(family(page).first().locator('select')).toHaveValue('orchard')
    await settings(page).click()
    await archive(page).click()
    await sheet(page).locator('button[value="archive"]').click()
    await expect(bringBack(page)).toBeVisible()
    await page.screenshot({ path: info.outputPath('no-js.png') })
    await bringBack(page).click()
    await expect(bringBack(page)).toHaveCount(0)
  })
})
