import { expect } from '@playwright/test'
import { manage, read, test } from './fixture'
import { longTitle, type Mode } from './protocol'
import { focused, noOverflow, readyForCapture, wrapped } from './theme-checks'

const catalogue = `${manage}/artefacts`
const gallery = `${read}/?public=1`
const documentUrl = `${read}/a/horizons-2027/`
const modes: { name: Mode; topbar: boolean; featured: boolean }[] = [
  { name: 'atlas-directory', topbar: false, featured: false },
  { name: 'press-publication', topbar: true, featured: true },
]

for (const { name, topbar, featured } of modes) {
  test(`${name} restricted member and anonymous gallery`, async ({ page, forge }, testInfo) => {
    test.setTimeout(120_000)
    const mobile = testInfo.project.name === 'mobile'
    // Seed as the administrator before switching Manage to an ungranted external reader.
    await forge.seed({ longTitle: true })
    await forge.firstUse('reader')

    const original = await page.goto(documentUrl)
    expect(original?.status()).toBe(200)
    const originalHtml = await original?.text()
    forge.mode(name)

    await page.goto(catalogue)
    const shell = page.locator('.forge-shell')
    const drawer = page.locator('.forge-drawer')
    const drawerNavigation = topbar || mobile
    await expect(shell).toHaveCount(1)
    await expect(page.locator('.forge-shell--topbar')).toHaveCount(topbar ? 1 : 0)
    await expect(page.getByRole('banner')).toHaveCount(1)
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('.forge-tray__sections')).toHaveCount(topbar ? 0 : 1)
    const results = page.locator('[data-catalogue-results]')
    await expect(results.locator('.forge-catalogue-title')).toHaveText([
      longTitle,
      'Carnet de terrain',
      'Field notes',
    ])
    await expect(results).not.toContainText('Rapport trimestriel')
    await expect(page.locator('a[href*="rapport-t3"]')).toHaveCount(0)
    const row = results.locator('tr').filter({ hasText: longTitle })
    await expect(row.locator('.forge-catalogue-access')).toBeVisible()
    await expect(row.locator('.forge-catalogue-action a')).toBeVisible()
    // Desktop rows expand their ellipsized title on keyboard focus.
    const title = row.locator('.forge-catalogue-title')
    if (!mobile) await focused(title, page)
    await wrapped(title.locator('span'))
    const menu = drawer.locator('summary')
    if (topbar && !mobile) {
      await menu.press('Enter')
      await page.keyboard.press('Tab')
      await expect(drawer.locator('nav a[href="/artefacts"]')).toBeFocused()
    }
    await page.evaluate(() => window.scrollTo(0, 0))
    await readyForCapture(page)
    await page.screenshot({ path: testInfo.outputPath('manage.png'), fullPage: true })

    if (mobile) await menu.click()
    if (!drawerNavigation) await expect(drawer).toBeHidden()
    await noOverflow(page)
    const navigation = drawerNavigation ? drawer : page.locator('.forge-tray__sections')
    await expect(navigation.locator('nav a[href="/artefacts"]')).toBeVisible()
    await expect(navigation.locator('nav a[href^="/admin"]')).toHaveCount(0)
    await navigation.locator('.forge-account__trigger').click()
    const account = navigation.locator('.forge-account-menu')
    await expect(account).toBeVisible()
    await expect(account).toContainText('reader@example.test')
    await expect(account.locator('a[href="/connect"]')).toBeVisible()
    await expect(account.locator('a[href="/tokens"]')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // On a non-catalogue page the shortcut must reveal and focus drawer search when needed.
    await page.goto(`${manage}/connect`)
    await expect(page.getByRole('main')).toHaveCount(1)
    await page.keyboard.press('Control+k')
    const search = page.locator('[data-forge-search]:focus')
    await expect(search).toBeVisible()
    if (drawerNavigation) await expect(drawer).toHaveAttribute('open', '')
    await search.fill('Horizons')
    await search.press('Enter')
    await expect(page).toHaveURL(/\/artefacts\?q=Horizons/)
    await expect(results.locator('.forge-catalogue-title')).toHaveText([longTitle])

    // Visit Read before the reading room creates a Read-host session.
    await page.goto(gallery)
    const cards = page.locator('.forge-panel--gallery .forge-gallery__card')
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('.forge-panel__header .forge-language-switch')).toBeVisible()
    await expect(page.locator(`.forge-public-footer a[href="${catalogue}"]`)).toBeVisible()
    await expect(cards.locator('.forge-gallery__title')).toHaveText([
      longTitle,
      'Carnet de terrain',
      'Field notes',
    ])
    await expect(page.locator('body')).not.toContainText('Rapport trimestriel')
    await expect(page.locator('a[href*="rapport-t3"]')).toHaveCount(0)
    await expect(page.locator('.forge-tag-filter')).not.toContainText('finance')
    await expect(page.locator('.forge-gallery__read')).toHaveCount(featured ? 1 : 0)
    await expect(page.locator('.forge-gallery__item').first()).toHaveCSS(
      'grid-column-end',
      featured ? '-1' : 'auto',
    )
    await expect(cards.first()).toHaveAttribute('rel', 'noreferrer')
    await expect(cards.first()).toHaveAttribute('href', documentUrl)
    await expect(cards.nth(1)).toHaveAttribute('href', `${read}/a/terrain/`)
    await expect(cards.nth(2)).toHaveAttribute('href', `${read}/a/field-notes/`)
    await wrapped(cards.first().locator('.forge-gallery__title'))
    await expect(page.locator('.forge-public-search input[name="q"]')).toBeVisible()
    await expect(page.locator('.forge-public-search select[name="tag"]')).toBeVisible()
    await expect(page.locator('.forge-public-count')).toBeVisible()
    await expect(page.locator('.forge-views a')).toHaveCount(2)
    await page.evaluate(() => window.scrollTo(0, 0))
    await readyForCapture(page)
    await page.screenshot({ path: testInfo.outputPath('gallery.png'), fullPage: true })

    await page.locator('.forge-views a[href*="view=list"]').click()
    await expect(page.locator('.forge-gallery--list .forge-gallery__title')).toHaveText([
      longTitle,
      'Carnet de terrain',
      'Field notes',
    ])
    await expect(page.locator('.forge-gallery__read')).toHaveCount(0)
    await page.goto(gallery)
    await page.locator('.forge-public-search select[name="tag"]').selectOption('strategy')
    await page.locator('.forge-public-search button').click()
    await expect(cards.locator('.forge-gallery__title')).toHaveText([longTitle])
    await cards.first().click()
    await expect(page).toHaveURL(documentUrl)
    await expect(page.getByRole('heading', { name: 'Une année sur le terrain' })).toBeVisible()
    const themedDocument = await page.goto(documentUrl)
    expect(themedDocument?.status()).toBe(200)
    expect(await themedDocument?.text()).toBe(originalHtml)

    await page.goto(catalogue)
    await results.locator('.forge-catalogue-action a').first().click()
    await expect(page).toHaveURL(`${manage}/view/horizons-2027`)
    await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
    await expect(page.locator('.forge-shell')).not.toHaveClass(/forge-shell--topbar/)
    await expect(page.locator('.forge-tray__sections')).toHaveCount(1)
    await expect(
      page.frameLocator('.forge-room__frame').frameLocator('#forge-guest-artefact').getByRole('heading', {
        name: 'Une année sur le terrain',
      }),
    ).toBeVisible()
    await noOverflow(page)

    forge.mode('off')
    await page.goto(gallery)
    await expect(page.locator('.forge-panel--gallery')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(longTitle)
    await expect(page.locator(`a[href="${catalogue}"]`)).toBeVisible()
  })
}
