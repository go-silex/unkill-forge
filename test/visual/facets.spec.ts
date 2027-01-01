import { expect, type Page } from '@playwright/test'
import { brandStylesheet } from '../../src/brand-style'
import { manage, test } from './fixture'
import { contrast, noOverflow, readyForCapture } from './theme-checks'

const catalogue = `${manage}/artefacts`

function params(page: Page) {
  return new URL(page.url()).searchParams
}

async function showFilters(page: Page, control: string) {
  if (!(await page.locator(control).first().isVisible())) {
    await page.locator('.forge-catalogue-filters > summary').click()
  }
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
  await expect(controls.locator('.forge-button--primary')).toBeHidden()
  await expect(client.locator('option[value="client-acme"]')).toBeAttached()
  await expect(type.locator('option[value="type-brief"]')).toBeAttached()
  await expect(group.locator('option[value="review-team"]')).toContainText('Review team')
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('configured-catalogue.png') })

  await showFilters(page, 'select[name="facet"]')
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

  await page.locator('.forge-catalogue-filters > summary').click()
  await page.evaluate(() => window.scrollTo(0, 0))
  const first = results.locator('.forge-catalogue-table tbody tr').first()
  await expect(first.locator('.forge-catalogue-access')).toBeVisible()
  await expect(first.locator('.forge-catalogue-access')).toBeInViewport({ ratio: 1 })
  await expect(first.locator('.forge-catalogue-action a').last()).toBeInViewport({ ratio: 1 })
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('configured-filtered.png') })
  await first.locator('.forge-catalogue-title').click()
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
  await showFilters(page, 'select[name="facet"]')
  await client.selectOption('client-acme')
  await client.selectOption('client-beta')
  await type.selectOption('type-report')
  await type.selectOption('type-brief')
  await expect(titles).toHaveText(['Beta brief'])
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-beta', 'type-brief'])
  // The open filters float over the list: Escape puts them away and gives the focus back.
  await type.press('Escape')
  await expect(type).toBeHidden()
  await expect(page.locator('.forge-catalogue-filters > summary')).toBeFocused()
  // Leaving them with the keyboard puts them away too.
  await page.locator('.forge-catalogue-filters > summary').press('Enter')
  await expect(type).toBeVisible()
  await page.locator('.forge-catalogue-views button').first().focus()
  await expect(type).toBeHidden()
  await page.locator('.forge-catalogue-views button[value="grid"]').click()
  await expect(page.locator('[data-catalogue-feed="grid"]')).toBeVisible()
  await expect(results).toContainText('Beta brief')
  await expect.poll(() => params(page).getAll('facet')).toEqual(['client-beta', 'type-brief'])
  await page.locator('.forge-catalogue-views button[value="list"]').click()
  await expect(titles).toHaveText(['Beta brief'])
})

test('a retained tag can be cleared without conflicting with a family', async ({ page, forge }) => {
  forge.mode('facets')
  await forge.demo('facets')
  await page.goto(`${catalogue}?view=list&tag=legacy`)
  const legacy = page.locator('select[name="tag"]')
  await expect(legacy.locator('option')).toHaveCount(2)
  await expect(legacy).toHaveValue('legacy')
  await showFilters(page, 'select[name="facet"]')
  await page.locator('select[name="facet"]').first().selectOption('client-beta')
  await expect(page.locator('.forge-empty')).toBeVisible()
  await legacy.selectOption('')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Beta brief'])
  expect(params(page).has('tag')).toBe(false)
  expect(params(page).getAll('facet')).toEqual(['client-beta'])
})

test('an administrator creates a manual group and combines filters across statuses', async ({
  page,
  forge,
}, testInfo) => {
  forge.mode('default')
  await page.goto(`${manage}/groups`)
  const create = page.locator('.forge-action:has(button[value="create"])')
  await create.locator(':scope > button').click()
  await expect(create.locator('input[name="slug"]')).toBeVisible()
  await expect(create.locator('[name="provider"]')).toHaveCount(0)
  await create.locator('input[name="name"]').fill('Document review')
  await create.locator('input[name="slug"]').fill('document-review')
  await create.locator('select[name="affiliation"]').selectOption('internal')
  await create.locator('button[value="create"]').click()
  const group = page.getByRole('link', { name: 'Document review' })
  await expect(group).toBeVisible()
  const french = testInfo.project.use.locale === 'fr-FR'
  const filters = page.getByRole('form', { name: french ? 'Filtres des groupes' : 'Group filters' })
  const status = filters.getByRole('combobox', { name: french ? 'État' : 'Status' })
  const apply = filters.getByRole('button', { name: french ? 'Appliquer les filtres' : 'Apply filters' })
  await status.selectOption('archived')
  await apply.click()
  await expect(group).toHaveCount(0)
  await status.selectOption('active')
  await filters
    .getByRole('combobox', { name: french ? 'Catégorie' : 'Kind' })
    .selectOption({ label: french ? 'Sans catégorie' : 'Uncategorized' })
  await apply.click()
  await expect(group).toBeVisible()
  expect(params(page).get('kind')).toBe('-')
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('group-filters.png') })
})

test('filters restart at the first page after membership changes', async ({ page, forge }) => {
  forge.mode('facets')
  await forge.demo('paginated')
  await page.goto(`${catalogue}?view=list`)
  const continuation = await page.locator('.forge-page-link').getAttribute('href')
  if (!continuation) throw new Error('Expected a continuation')
  await page.goto(`${manage}/groups/review-team`)
  const join = page.locator('.forge-action:has(button[value="add-member"])')
  await join.locator(':scope > button').click()
  await join.locator('select[name="memberId"]').selectOption({ index: 1 })
  await join.locator('button[value="add-member"]').click()
  await expect(join).toHaveCount(0)
  const stale = new URL(continuation, manage).href
  await page.goto(stale)
  await expect(page.locator('[data-catalogue-feed]')).toHaveCount(0)
  await expect(page.locator('[data-catalogue-count]')).toHaveCount(0)

  // Resume typing while the first search is in flight, before the next debounce.
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === '/artefacts' && url.searchParams.get('q') === 'Be',
    async (route) => {
      started.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  const search = page.locator('input[name="q"]')
  await search.fill('Be')
  await started.promise
  await search.pressSequentially('ta')
  release.resolve()
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Beta brief'])
  await expect(search).toHaveValue('Beta')
  await expect(search).toBeFocused()
  await expect(page.locator('[data-catalogue-count]')).toHaveText('1')
  expect(params(page).get('q')).toBe('Beta')
  expect(params(page).has('cursor')).toBe(false)

  await page.goto(stale)
  await expect(page.locator('[data-catalogue-feed]')).toHaveCount(0)
  await showFilters(page, 'select[name="facet"]')
  await page.locator('select[name="facet"]').first().selectOption('client-beta')
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Beta brief'])
  expect(params(page).has('cursor')).toBe(false)
  expect(params(page).getAll('facet')).toEqual(['client-beta'])
})

test('unconfigured catalogue filters update automatically', async ({ page, forge }) => {
  await forge.seed()
  await page.goto(`${catalogue}?view=list`)
  const controls = page.locator('.forge-catalogue-controls')
  await expect(controls.locator('select[name="facet"], select[name="group"]')).toHaveCount(0)
  const tag = controls.locator('input[name="tag"]')
  await showFilters(page, 'input[name="tag"]')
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
  // Enter submits the form itself through the hidden button.
  const submitted = page.waitForRequest((request) => request.isNavigationRequest())
  await controls.locator('input[name="q"]').press('Enter')
  await submitted
})

test('Apply stays and submits the filters when the catalogue script fails', async ({ page, forge }) => {
  await forge.seed()
  await page.addInitScript(() => {
    Intl.NumberFormat = (() => {
      throw new Error('Unavailable')
    }) as unknown as typeof Intl.NumberFormat
  })
  await page.goto(`${catalogue}?view=list`)
  const controls = page.locator('.forge-catalogue-controls')
  await controls.locator('input[name="q"]').fill('Horizons')
  await expect(page.locator('.forge-catalogue-title')).not.toHaveCount(1)
  await controls.getByRole('button', { name: /^(Apply|Appliquer)$/ }).click()
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['Horizons 2027'])
  await page.waitForLoadState()
  await page.clearPageErrors()
})

test.describe('native form without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('submits configured filters as browser GET parameters', async ({ page, forge }) => {
    forge.mode('facets')
    await forge.demo('facets')
    await page.goto(`${catalogue}?view=list&tag=legacy`)
    const controls = page.locator('.forge-catalogue-controls')
    const families = controls.locator('select[name="facet"]')
    await showFilters(page, 'select[name="tag"]')
    await controls.locator('select[name="tag"]').selectOption('')
    await families.nth(0).selectOption('client-acme')
    await families.nth(1).selectOption('type-brief')
    await controls.locator('select[name="group"]').selectOption('review-team')
    await expect(page.locator('.forge-catalogue-title')).toHaveText(['Acme brief'])
    await controls.locator('.forge-button--primary').click()
    await expect(controls.locator('[name="tag"]')).toHaveCount(0)
    expect(params(page).getAll('facet')).toEqual(['client-acme', 'type-brief'])
    expect(params(page).get('group')).toBe('review-team')
    await expect(page.locator('.forge-catalogue-title')).toHaveText(['Acme brief'])
    // The open filters stay below the toolbar, even when it takes several lines.
    await showFilters(page, 'select[name="group"]')
    const toolbar = await controls.boundingBox()
    const fields = await page.locator('.forge-catalogue-filters__fields').boundingBox()
    if (!toolbar || !fields) throw new Error('Expected the toolbar and its open filters')
    expect(fields.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height)
  })

  test('keeps the text on any accent readable in both modes', async ({ page, forge }) => {
    await forge.seed()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto(`${catalogue}?view=list`)
      const apply = page.locator('.forge-catalogue-controls .forge-button--primary')
      await contrast(apply)
      // What a theme does when it sets the accent alone.
      for (const accent of ['#171717', '#a7481c', '#0000ff', '#ffd400', '#9bcaff']) {
        await page.evaluate((value) => {
          document.documentElement.style.setProperty('--forge-accent', value)
        }, accent)
        await contrast(apply)
      }
      // Around the switch between the two texts: readable, and never the colour of the accent.
      for (const accent of ['#f00082', 'oklch(61.938% 0 0)', 'oklch(61.99% 0 0)', 'oklch(62.01% 0 0)']) {
        await page.evaluate((value) => {
          document.documentElement.style.setProperty('--forge-accent', value)
        }, accent)
        await contrast(apply, 'text', 3)
      }
    }
    // `BRAND.accent`, through the stylesheet the Worker makes of it.
    await page.route('**/style.css', (route) =>
      route.fulfill({ contentType: 'text/css', body: brandStylesheet('#123a6f') }),
    )
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto(`${catalogue}?view=list`)
      const apply = page.locator('.forge-catalogue-controls .forge-button--primary')
      await expect(apply).toHaveCSS('background-color', 'rgb(18, 58, 111)')
      await contrast(apply)
    }
  })
})
