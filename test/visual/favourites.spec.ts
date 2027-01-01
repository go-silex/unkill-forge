import { expect, type Locator, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

const catalogue = `${manage}/artefacts`

async function showFilters(page: Page) {
  if (!(await page.locator('select[name="facet"]').first().isVisible())) {
    await page.locator('.forge-catalogue-filters > summary').click()
  }
}

// The open filters float over the list.
async function hideFilters(page: Page) {
  const disclosure = page.locator('.forge-catalogue-filters')
  if ((await disclosure.getAttribute('open')) !== null) await disclosure.locator('summary').click()
}

async function touchTarget(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
}

test('favourites combine with filters and survive list and grid changes', async ({
  page,
  forge,
}, testInfo) => {
  forge.mode('facets')
  await forge.demo('facets')
  await page.goto(`${catalogue}?view=list`)
  const controls = page.locator('.forge-catalogue-controls')
  const checkbox = controls.locator('input[name="favourites"]')
  const results = page.locator('[data-catalogue-results]')
  const titles = results.locator('.forge-catalogue-title')
  const row = results.locator('[data-artefact-id]').filter({ hasText: 'Acme brief' })

  await showFilters(page)
  await checkbox.check()
  await expect.poll(() => new URL(page.url()).searchParams.get('favourites')).toBe('1')
  await expect(results.locator('.forge-empty')).toContainText(/No favourites yet|Aucun favori/i)
  await checkbox.uncheck()
  await expect(titles).toHaveCount(3)

  const save = row.locator('.forge-favourite')
  await expect(save).toHaveAttribute('name', 'save')
  await expect(save).toHaveAttribute('aria-pressed', 'false')
  await save.focus()
  await expect(save).toBeFocused()
  await save.press('Enter')
  await expect(row.locator('.forge-favourite')).toHaveAttribute('name', 'remove')
  await expect(row.locator('.forge-favourite')).toHaveAttribute('aria-pressed', 'true')

  await showFilters(page)
  await checkbox.check()
  await expect(titles).toHaveText(['Acme brief'])
  const facets = controls.locator('select[name="facet"]')
  await facets.nth(0).selectOption('client-acme')
  await facets.nth(1).selectOption('type-brief')
  await controls.locator('select[name="group"]').selectOption('review-team')
  await controls.locator('select[name="sort"]').selectOption('title')
  await controls.locator('input[name="q"]').fill('Acme')
  await expect(titles).toHaveText(['Acme brief'])
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Acme')
  await expect
    .poll(() => new URL(page.url()).searchParams.getAll('facet'))
    .toEqual(['client-acme', 'type-brief'])
  await expect.poll(() => new URL(page.url()).searchParams.get('group')).toBe('review-team')

  const mobile = testInfo.project.name === 'mobile'
  if (mobile) await touchTarget(controls.locator('.forge-catalogue-scopes label:has([name="favourites"])'))
  const disclosure = page.locator('.forge-catalogue-filters')
  await hideFilters(page)
  await expect(disclosure).not.toHaveAttribute('open', '')
  await expect(disclosure.locator('summary')).toContainText(/Acme/i)
  await expect(disclosure.locator('summary')).toContainText(/brief/i)
  await expect(disclosure.locator('summary')).toContainText(/Review team/i)
  if (mobile) {
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(row).toBeInViewport({ ratio: 1 })
    await expect(row.locator('.forge-catalogue-access')).toBeInViewport({ ratio: 1 })
    for (const link of await row.locator('.forge-catalogue-action a').all()) {
      await expect(link).toBeInViewport({ ratio: 1 })
      await touchTarget(link)
    }
    await touchTarget(row.locator('.forge-favourite'))
    await touchTarget(disclosure.locator('summary'))
  }
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('favourites.png') })
  await row.locator('.forge-catalogue-title').click()
  await expect(page).toHaveURL(`${manage}/view/acme-brief`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await page.goBack()
  await expect(titles).toHaveText(['Acme brief'])

  await page.locator('.forge-catalogue-summary > a').click()
  await expect(titles).toHaveCount(3)
  const summaryReset = new URL(page.url()).searchParams
  expect(summaryReset.get('sort')).toBe('title')
  expect(summaryReset.get('view')).toBe('list')
  expect(summaryReset.has('favourites')).toBe(false)
  expect(summaryReset.has('q')).toBe(false)
  expect(summaryReset.has('group')).toBe(false)
  expect(summaryReset.getAll('facet')).toEqual([])

  await showFilters(page)
  await checkbox.check()
  await expect(titles).toHaveText(['Acme brief'])
  await hideFilters(page)
  await controls.locator('input[name="q"]').fill('nothing-matches')
  await expect(results.locator('.forge-empty')).toContainText(/No results|Aucun résultat/i)
  await expect(results.locator('.forge-empty')).not.toContainText(/No favourites yet|Aucun favori/i)
  await results.locator('.forge-empty a[href^="/artefacts"]').click()
  await expect(titles).toHaveCount(3)
  const reset = new URL(page.url()).searchParams
  expect(reset.has('favourites')).toBe(false)
  expect(reset.has('q')).toBe(false)
  expect(reset.has('group')).toBe(false)
  expect(reset.getAll('facet')).toEqual([])
  expect(reset.get('view')).toBe('list')
  expect(reset.get('sort')).toBe('title')

  await showFilters(page)
  await checkbox.check()
  await expect(titles).toHaveText(['Acme brief'])
  await hideFilters(page)
  await page.locator('.forge-catalogue-views button[value="grid"]').click()
  const card = results.locator('[data-artefact-id]').filter({ hasText: 'Acme brief' })
  await expect(page.locator('[data-catalogue-feed="grid"]')).toBeVisible()
  await expect(card.locator('.forge-favourite')).toHaveAttribute('aria-pressed', 'true')
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('favourites-grid.png') })
  await card.locator('.forge-favourite').focus()
  await card.locator('.forge-favourite').press('Enter')
  await expect(results.locator('.forge-empty')).toContainText(/No favourites yet|Aucun favori/i)
  expect(new URL(page.url()).pathname).toBe('/artefacts')
  expect(new URL(page.url()).searchParams.get('view')).toBe('grid')
  expect(new URL(page.url()).searchParams.get('favourites')).toBe('1')
})

test('star documents in the default catalogue and filter by exact tag', async ({ page, forge }, testInfo) => {
  await forge.seed()
  await page.goto(catalogue)
  const star = page.locator('.forge-favourite').first()
  await star.click()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  expect(new URL(page.url()).pathname).toBe('/artefacts')
  await page.goto(catalogue)
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('catalogue-starred.png') })
  await page.locator('.forge-catalogue-filters > summary').press('Enter')
  const checkbox = page.locator('[name="favourites"]')
  await checkbox.focus()
  await checkbox.press('Space')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Horizons 2027'])
  const tag = page.locator('input[name="tag"]')
  await tag.fill('finance')
  await expect(page.locator('.forge-empty')).toContainText(/No results|Aucun résultat/)
  await tag.fill('strategy')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Horizons 2027'])
})

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'live catalogue' : 'native catalogue', () => {
    test.use({ javaScriptEnabled })

    test('star on the second page keeps the document and its new state in view', async ({ page, forge }) => {
      forge.mode('facets')
      await forge.demo('paginated')
      await page.goto(`${catalogue}?view=list`)
      const next = page.locator('.forge-page-link')
      const target = page
        .locator('[data-artefact-id]')
        .filter({ hasText: 'Acme brief' })
        .locator('.forge-favourite')
      await expect(target).toHaveCount(0)
      if (javaScriptEnabled) await next.scrollIntoViewIfNeeded()
      else await next.click()
      await expect(target).toHaveAttribute('name', 'save')
      await target.press('Enter')
      await expect(target).toHaveAttribute('name', 'remove')
      await expect(target).toBeInViewport({ ratio: 1 })
      expect(new URL(page.url()).searchParams.has('cursor')).toBe(true)
      await target.press('Enter')
      await expect(target).toHaveAttribute('name', 'save')
      await expect(target).toBeInViewport({ ratio: 1 })
    })

    test('a folded invalid tag explains why filtering is blocked', async ({ page, forge }) => {
      await forge.seed()
      await page.goto(catalogue)
      const disclosure = page.locator('.forge-catalogue-filters > summary')
      const tag = page.locator('input[name="tag"]')
      await disclosure.click()
      await tag.fill('Finance')
      await disclosure.click()
      await expect(tag).toBeHidden()
      await page.locator('select[name="sort"]').selectOption('title')
      if (!javaScriptEnabled) await page.locator('.forge-catalogue-controls .forge-button--primary').click()
      await expect(page.locator('#catalogue-tag-error')).toBeVisible()
      if (javaScriptEnabled) await expect(tag).toBeFocused()
      expect(new URL(page.url()).searchParams.has('sort')).toBe(false)
      if (!(await tag.isVisible())) await disclosure.click()
      await tag.fill('finance')
      await page.locator('input[name="favourites"]').check()
      if (!javaScriptEnabled) await page.locator('.forge-catalogue-controls .forge-button--primary').click()
      await expect(page.locator('.forge-empty')).toContainText(/No favourites yet|Aucun favori/i)
      expect(new URL(page.url()).searchParams.get('tag')).toBe('finance')
    })
  })
}

test.describe('favourites without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('native POST and GET keep the selected filters', async ({ page, forge }) => {
    forge.mode('facets')
    await forge.demo('facets')
    await page.goto(`${catalogue}?view=list&facet=client-acme`)
    const row = page.locator('[data-artefact-id]').filter({ hasText: 'Acme brief' })
    await row.locator('.forge-favourite').focus()
    await row.locator('.forge-favourite').press('Enter')
    await expect(row.locator('.forge-favourite')).toHaveAttribute('aria-pressed', 'true')
    expect(new URL(page.url()).searchParams.getAll('facet')).toEqual(['client-acme'])
    const controls = page.locator('.forge-catalogue-controls')
    await showFilters(page)
    await controls.locator('input[name="favourites"]').check()
    await controls.locator('.forge-button--primary').click()
    await expect(page.locator('.forge-catalogue-title')).toHaveText(['Acme brief'])
    expect(new URL(page.url()).searchParams.get('favourites')).toBe('1')
    // Native GET also submits the empty Type menu.
    expect(new URL(page.url()).searchParams.getAll('facet')).toEqual(['client-acme', ''])
    await row.locator('.forge-favourite').press('Enter')
    await expect(page.locator('.forge-empty')).toContainText(/No favourites yet|Aucun favori/i)
    expect(new URL(page.url()).searchParams.get('favourites')).toBe('1')
  })
})
