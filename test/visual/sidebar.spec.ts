import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

const catalogue = `${manage}/artefacts`

// The bar on a wide screen; the same entries in the menu on a phone.
async function sidebar(page: Page, mobile: boolean) {
  if (!mobile) return page.locator('.forge-tray__sections')
  const drawer = page.locator('.forge-drawer')
  if ((await drawer.getAttribute('open')) === null) await drawer.locator('summary').click()
  return drawer
}

test('the sidebar leads to documents, own documents, favourites and administration', async ({
  page,
  forge,
}, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  await forge.seed()
  await page.goto(catalogue)
  let bar = await sidebar(page, mobile)
  await expect(bar.locator('.forge-nav a')).toHaveText(
    mobile
      ? ['Nouveau', 'Tous les documents', 'Mes documents', 'Favoris', 'Administration']
      : ['New', 'All documents', 'My documents', 'Favourites', 'Administration'],
  )
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('sidebar.png') })

  await bar.locator('a[href="/artefacts?mine=1"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(mobile ? 'Mes documents' : 'My documents')
  bar = await sidebar(page, mobile)
  await expect(bar.locator('.forge-nav [aria-current]')).toHaveText(mobile ? 'Mes documents' : 'My documents')

  // The filter form changes the list in place: the title and the marked entry follow.
  if (mobile) await bar.locator('summary').click()
  await page.locator('.forge-catalogue-filters > summary').click()
  await page.locator('input[name="mine"]').uncheck()
  await expect(page).toHaveURL((url) => !url.searchParams.has('mine'))
  bar = await sidebar(page, mobile)
  await expect(bar.locator('.forge-nav [aria-current]')).toHaveText(
    mobile ? 'Tous les documents' : 'All documents',
  )

  await bar.locator('.forge-nav__admin a').click()
  await expect(page).toHaveURL(`${manage}/admin`)
  bar = await sidebar(page, mobile)
  await expect(bar.locator('.forge-nav__admin a')).toHaveAttribute('aria-current', 'page')
  if (mobile) await bar.locator('summary').click()
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('administration.png') })
  await page.locator('.forge-places a[href="/admin/deleted"]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/admin/deleted`)
  bar = await sidebar(page, mobile)
  await expect(bar.locator('.forge-nav__admin a')).toHaveAttribute('aria-current', 'true')

  // New is a button until its own page is open; then it looks like any current entry.
  const create = bar.locator('.forge-nav__new')
  const colour = () => create.evaluate((element) => getComputedStyle(element).backgroundColor)
  const idle = await colour()
  await create.click()
  await expect(page).toHaveURL(`${manage}/connect#first-publish`)
  bar = await sidebar(page, mobile)
  await expect(create).toHaveAttribute('aria-current', 'page')
  expect(await colour()).not.toBe(idle)

  await page.locator('.forge-brand').click()
  await expect(page).toHaveURL(catalogue)
})

test('a long list keeps administration and the account in view', async ({ page, forge }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'The menu of a phone scrolls with the page')
  await forge.seed()
  await page.goto(catalogue)
  const list = page.locator('.forge-tray__sections .forge-nav__documents')
  await list.evaluate((element) => {
    for (let copy = 0; copy < 60; copy++) element.append(element.children[0].cloneNode(true))
  })
  await expect(page.locator('.forge-tray__sections .forge-nav__admin')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.forge-tray__sections .forge-account__trigger')).toBeInViewport({ ratio: 1 })
  await list.locator('a').last().focus()
  await expect(list.locator('a').last()).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('long-list.png') })
})

test('the list keeps every title readable and every action inside beside the sidebar', async ({
  page,
  forge,
}, testInfo) => {
  test.skip(testInfo.project.name === 'mobile')
  await forge.seed()
  await page.goto(`${catalogue}?view=list`)
  const rows = page.locator('.forge-catalogue-table tbody tr')
  for (const width of [730, 970, 1210, 1290]) {
    await page.setViewportSize({ width, height: 900 })
    const table = await page.locator('.forge-catalogue-table').boundingBox()
    for (const row of await rows.all()) {
      const title = await row.locator('.forge-catalogue-title').boundingBox()
      expect.soft(title?.width, `title at ${width}`).toBeGreaterThan(100)
      for (const part of await row.locator('.forge-catalogue-actions > *').all()) {
        const box = await part.boundingBox()
        expect
          .soft((box?.x ?? 0) + (box?.width ?? 0), `actions at ${width}`)
          .toBeLessThanOrEqual((table?.x ?? 0) + (table?.width ?? 0))
      }
    }
    await noOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`list-${width}.png`) })
  }
})

test('the grid fills a wide screen beside the named view switch', async ({ page, forge }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  await forge.seed()
  await page.goto(`${catalogue}?view=grid`)
  const display = page.locator('.forge-catalogue-display')
  await expect(display.locator('select[name="sort"]')).toBeVisible()
  await expect(display.locator('button')).toHaveText(mobile ? ['Grille', 'Liste'] : ['Grid', 'List'])
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('grid.png') })

  const columns = () =>
    page
      .locator('.forge-gallery')
      .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length)
  if (!mobile) {
    const before = await columns()
    await page.setViewportSize({ width: 2560, height: 1200 })
    expect(await columns()).toBeGreaterThan(before)
    const [content, grid] = await Promise.all(
      ['.forge-content', '.forge-gallery'].map((part) => page.locator(part).boundingBox()),
    )
    // Only the page padding remains on each side.
    expect((content?.width ?? 0) - (grid?.width ?? 0)).toBeLessThan(150)
    expect(content?.width).toBeGreaterThan(2200)
    await page.screenshot({ path: testInfo.outputPath('grid-wide.png') })
  }

  // The choice outlives the visit, without JavaScript too.
  await display.locator('button[value="list"]').click()
  await page.goto(catalogue)
  await expect(page.locator('[data-catalogue-feed="list"]')).toBeVisible()
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('filters, sort and views still work', async ({ page, forge }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    await forge.seed()
    await page.goto(catalogue)
    await page.locator('.forge-catalogue-filters > summary').click()
    await page.locator('input[name="mine"]').check()
    await page.locator('select[name="sort"]').selectOption('title')
    await page.locator('.forge-catalogue-controls > .forge-button').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      mobile ? 'Mes documents' : 'My documents',
    )
    await expect(page.locator('select[name="sort"]')).toHaveValue('title')
    await page.locator('.forge-catalogue-views button[value="grid"]').click()
    await expect(page).toHaveURL((url) => url.searchParams.get('mine') === '1')
    await expect(page.locator('[data-catalogue-feed="grid"]')).toBeVisible()
    const bar = await sidebar(page, mobile)
    await expect(bar.locator('.forge-nav [aria-current="page"]')).toHaveCount(1)
  })
})
