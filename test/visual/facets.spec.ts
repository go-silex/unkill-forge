import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

const catalogue = `${manage}/artefacts`

function params(page: Page) {
  return new URL(page.url()).searchParams
}

test('configured catalogue filters update without Apply', async ({ page, forge }, testInfo) => {
  forge.mode('facets')
  await forge.demo('facets')
  await page.goto(`${catalogue}?view=list`)
  const controls = page.locator('.forge-catalogue-controls')
  const families = controls.locator('select[name="facet"]')
  const client = families.nth(0)
  const type = families.nth(1)
  const group = controls.locator('select[name="group"]')
  const results = page.locator('[data-catalogue-results]')
  const titles = results.locator('.forge-catalogue-title')
  await expect(families).toHaveCount(2)
  await expect(client.locator('option[value="client-acme"]')).toBeAttached()
  await expect(type.locator('option[value="type-brief"]')).toBeAttached()
  await expect(group.locator('option[value="review-team"]')).toContainText('Review team')
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('configured-catalogue.png') })

  await client.selectOption('client-acme')
  await expect(titles).toHaveText(['Acme report', 'Acme brief'])
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-acme'])
  await group.selectOption('review-team')
  await expect(titles).toHaveText(['Acme brief'])
  await expect.poll(() => params(page).get('group')).toBe('review-team')
  await type.selectOption('type-report')
  await expect(results.locator('.forge-empty')).toBeVisible()
  await type.selectOption('type-brief')
  await expect(titles).toHaveText(['Acme brief'])
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-acme', 'type-brief'])
  await expect(client).toHaveValue('client-acme')
  await expect(type).toHaveValue('type-brief')

  const first = results.locator('.forge-catalogue-table tbody tr').first()
  await expect(first.locator('.forge-catalogue-access')).toBeVisible()
  await expect(first.locator('.forge-catalogue-access')).toBeInViewport({ ratio: 1 })
  await expect(first.locator('.forge-catalogue-action a')).toBeInViewport({ ratio: 1 })
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('configured-filtered.png') })
  await first.locator('.forge-catalogue-action a').click()
  await expect(page).toHaveURL(`${manage}/view/acme-brief`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await page.goto(`${catalogue}?view=list&facet=client-acme&facet=type-brief&group=review-team`)

  const search = controls.locator('input[name="q"]')
  await search.focus()
  await search.fill('Ac')
  await search.pressSequentially('me')
  await expect(titles).toHaveText(['Acme brief'])
  await expect.poll(() => params(page).get('q')).toBe('Acme')
  await expect(search).toBeFocused()
  await search.fill('nothing-matches')
  await expect(results.locator('.forge-empty')).toBeVisible()
  await expect(search).toBeFocused()
  await results.locator('.forge-empty a[href^="/artefacts"]').click()
  await expect(titles).toHaveCount(3)
  expect(params(page).getAll('facet')).toEqual([])
  expect(params(page).has('group')).toBe(false)

  // Quick changes must settle on the latest filters, not an earlier response.
  await client.selectOption('client-acme')
  await client.selectOption('client-beta')
  await type.selectOption('type-report')
  await type.selectOption('type-brief')
  await expect(titles).toHaveText(['Beta brief'])
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-beta', 'type-brief'])
  await page.locator('.forge-catalogue-views button[value="grid"]').click()
  await expect(page.locator('[data-catalogue-feed="grid"]')).toBeVisible()
  await expect(results).toContainText('Beta brief')
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-beta', 'type-brief'])
  await page.locator('.forge-catalogue-views button[value="list"]').click()
  await expect(titles).toHaveText(['Beta brief'])
})

test('unconfigured catalogue filters update automatically', async ({ page, forge }) => {
  await forge.seed()
  await page.goto(`${catalogue}?view=list`)
  const controls = page.locator('.forge-catalogue-controls')
  await expect(controls.locator('select[name="facet"], select[name="group"]')).toHaveCount(0)
  const tag = controls.locator('input[name="tag"]')
  await tag.fill('strategy')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Horizons 2027'])
  await expect.poll(() => params(page).get('tag')).toBe('strategy')
  await expect(tag).toBeFocused()
  await tag.fill('research')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Carnet de terrain'])
  await tag.fill('')
  const audience = controls.locator('select[name="visibility"]')
  await audience.selectOption('internal')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Rapport trimestriel'])
  await audience.selectOption('public')
  await controls.locator('select[name="sort"]').selectOption('title')
  await expect(page.locator('.forge-catalogue-title')).toHaveText([
    'Carnet de terrain',
    'Field notes',
    'Horizons 2027',
  ])
})

test.describe('native form without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('submits configured filters as browser GET parameters', async ({ page, forge }) => {
    forge.mode('facets')
    await forge.demo('facets')
    await page.goto(`${catalogue}?view=list`)
    const controls = page.locator('.forge-catalogue-controls')
    const families = controls.locator('select[name="facet"]')
    await families.nth(0).selectOption('client-acme')
    await families.nth(1).selectOption('type-brief')
    await controls.locator('select[name="group"]').selectOption('review-team')
    await expect(page.locator('.forge-catalogue-title')).toHaveCount(3)
    await controls.locator('button[type="submit"]').click()
    expect(params(page).getAll('facet')).toEqual(['client-acme', 'type-brief'])
    expect(params(page).get('group')).toBe('review-team')
    await expect(page.locator('.forge-catalogue-title')).toHaveText(['Acme brief'])
  })
})
