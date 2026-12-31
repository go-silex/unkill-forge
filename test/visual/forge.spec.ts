import { expect, type Locator, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

async function onScreen(locator: Locator) {
  await expect(locator).toBeVisible()
  await expect(locator).toBeInViewport({ ratio: 1 })
}

async function screenshot(page: Page, name: string) {
  await readyForCapture(page)
  // Every differing image is reported in one run; the test still fails.
  await expect.soft(page).toHaveScreenshot(name)
}

test('first publication from an empty catalogue', async ({ page, forge }, testInfo) => {
  const catalogue = `${manage}/artefacts`
  const results = page.locator('[data-catalogue-results]')

  await forge.firstUse('reader')
  await page.goto(catalogue)
  await expect(page.locator('html')).toHaveAttribute('lang', testInfo.project.name === 'mobile' ? 'fr' : 'en')
  const readerEmpty = results.locator('.forge-empty')
  await expect(readerEmpty).toBeVisible()
  await expect(readerEmpty).toContainText(
    testInfo.project.name === 'mobile' ? 'un administrateur Forge' : 'a Forge admin',
  )
  await expect(results.locator('a[href="/connect"]')).toHaveCount(0)
  await noOverflow(page)
  await page.goto(`${manage}/connect`)
  await expect(page.locator('#first-publish')).toHaveCount(0)

  await forge.firstUse('publisher')
  await page.goto(catalogue)
  const connect = results.locator('a[href="/connect"]')
  await expect(connect).toBeVisible()
  await results.focus()
  await page.keyboard.press('Tab')
  await expect(connect).toBeFocused()
  await connect.scrollIntoViewIfNeeded()
  await onScreen(connect)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/connect`)

  const firstPublish = page.locator('#first-publish')
  await expect(firstPublish).toBeVisible()
  await expect(firstPublish).toContainText('hello')
  await expect(firstPublish).toContainText('index.html')
  await expect(firstPublish).toContainText('<!doctype html><h1>Hello Forge</h1>')
  await expect(firstPublish).toContainText(/expectedRevision["']?\s*:\s*0/)
  await expect(firstPublish).toContainText(/not public|pas publiques/i)
  await expect(firstPublish).toContainText(/internal|interne/i)
  await expect(firstPublish).toContainText(/editor|édit/i)
  await noOverflow(page)
  await firstPublish.screenshot({ path: testInfo.outputPath('first-publish.png') })

  // This confirms publication of this synthetic file to the default private audience.
  await forge.confirmFirstPublish()
  await firstPublish.locator('a[href="/artefacts?q=hello"]').click()
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['hello'])

  const search = page.locator('.forge-catalogue-controls input[name="q"]')
  await search.fill('no-such-artefact')
  await search.press('Enter')
  await expect(results.locator('.forge-empty')).toBeVisible()
  await expect(results.locator('.forge-empty')).toContainText(/No results|Aucun résultat/)
  await expect(results.locator('a[href="/connect"]')).toHaveCount(0)
  const clear = results.locator('a[href^="/artefacts"]')
  await expect(clear).toBeVisible()
  await noOverflow(page)
  await clear.click()
  await expect(page.locator('.forge-catalogue-title')).toHaveText(['hello'])
  await page.locator('.forge-catalogue-title').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/view/hello`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(
    page
      .frameLocator('.forge-room__frame')
      .frameLocator('#forge-guest-artefact')
      .getByRole('heading', { name: 'Hello Forge' }),
  ).toBeVisible()
  await noOverflow(page)
})

test('visitor journeys across Manage and Read', async ({ page, forge }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  const catalogue = `${manage}/artefacts`
  const title = 'Horizons 2027'
  const detail = `${manage}/artefacts/horizons-2027`
  const room = `${manage}/view/horizons-2027`

  await page.goto(catalogue)
  await expect(page.locator('html')).toHaveAttribute('lang', mobile ? 'fr' : 'en')
  await expect(page.locator('[data-catalogue-results] .forge-empty')).toBeVisible()
  await expect(page.locator('[data-catalogue-results] a[href="/connect"]')).toBeVisible()
  await screenshot(page, 'empty.png')

  await forge.seed()
  await page.goto(catalogue)
  const rows = page.locator('.forge-catalogue-table tbody tr')
  await expect(page.locator('.forge-catalogue-title')).toHaveText([
    title,
    'Rapport trimestriel',
    'Carnet de terrain',
    'Field notes',
  ])
  if (mobile) {
    await onScreen(rows.first().locator('.forge-catalogue-access'))
    for (const link of await rows.first().locator('.forge-catalogue-action a').all()) await onScreen(link)
  }

  await page.keyboard.press('Control+k')
  const focused = page.locator('.forge-catalogue-controls input[name="q"]')
  await expect(focused).toBeFocused()
  await onScreen(focused)
  await expect(focused).toHaveCSS('outline-style', 'solid')
  await expect(focused).not.toHaveCSS('outline-width', '0px')
  await screenshot(page, 'catalogue.png')
  await page.keyboard.type('Horizons')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-catalogue-title')).toHaveText([title])
  await expect(page.locator('[data-catalogue-results]')).not.toContainText('Rapport trimestriel')
  await noOverflow(page)

  // Visit Read before the reading room creates a Read-host session.
  await page.goto(`${read}/?public=1`)
  const cards = page.locator('.forge-panel--gallery .forge-gallery__card')
  await expect(cards).toHaveCount(3)
  await expect(cards.locator('.forge-gallery__title')).toHaveText([title, 'Carnet de terrain', 'Field notes'])
  await expect(page.locator('body')).not.toContainText('Rapport trimestriel')
  await expect(page.locator('.forge-panel--gallery .forge-tag-filter')).not.toContainText('finance')
  await screenshot(page, 'gallery.png')
  await page.locator('.forge-public-search select.forge-tag-filter').selectOption('strategy')
  await page.locator('.forge-public-search button').click()
  await expect(cards.locator('.forge-gallery__title')).toHaveText([title])
  await noOverflow(page)
  await cards.filter({ hasText: title }).click()
  await expect(page).toHaveURL(`${read}/a/horizons-2027/`)
  await expect(page.getByRole('heading', { name: 'Une année sur le terrain' })).toBeVisible()
  await noOverflow(page)

  forge.mode('off')
  await page.goto(`${read}/?public=1`)
  await expect(page.locator('.forge-panel--gallery')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText(title)
  await expect(page.locator(`a[href="${catalogue}"]`)).toBeVisible()
  await screenshot(page, 'off.png')
  forge.mode('default')

  await page.goto(catalogue)
  const primary = rows.first().locator('.forge-catalogue-title')
  const star = rows.first().locator('.forge-favourite')
  const details = rows.first().locator('.forge-catalogue-action a').last()
  await expect(primary).toHaveAccessibleName(title)
  await expect(star).toHaveAccessibleName(new RegExp(` — ${title}$`))
  await expect(details).toHaveAccessibleName(`${mobile ? 'Détails' : 'Details'} — ${title}`)
  await primary.focus()
  await page.keyboard.press('Tab')
  await expect(star).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(details).toBeFocused()
  await primary.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(room)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(
    page
      .frameLocator('.forge-room__frame')
      .frameLocator('#forge-guest-artefact')
      .getByRole('heading', { name: 'Une année sur le terrain' }),
  ).toBeVisible()
  await page.getByRole('link', { name: mobile ? 'Retour' : 'Back', exact: true }).click()
  await expect(page).toHaveURL(catalogue)
  await details.click()
  await expect(page).toHaveURL(`${room}?panel=details`)
  await expect(page.locator('#forge-room-panel-details .forge-detail__current')).toContainText('2')
  await page.goto(detail)
  await expect(page.locator('.forge-detail__current')).toContainText('2')
  await expect(page.locator('.forge-detail__access')).toBeVisible()
  await screenshot(page, 'detail.png')
  const readAction = page.locator('.forge-detail__actions a').first()
  if (mobile) {
    await readAction.scrollIntoViewIfNeeded()
    await onScreen(readAction)
    const access = page.locator('.forge-detail__access summary')
    await access.scrollIntoViewIfNeeded()
    await onScreen(access)
  }
  await readAction.click()
  await expect(page).toHaveURL(/\/view\/horizons-2027/)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(
    page
      .frameLocator('.forge-room__frame')
      .frameLocator('#forge-guest-artefact')
      .getByRole('heading', { name: 'Une année sur le terrain' }),
  ).toBeVisible()
  const panel = page.locator('#forge-room-panel-comments')
  await expect(panel).toBeHidden()
  await screenshot(page, 'room.png')
  await page.locator('#forge-room-comments').click()
  await expect(panel.locator('.forge-comments__threads')).toContainText('The new opening works well.')
  await expect(panel.locator('.forge-comments__threads time')).toHaveAttribute(
    'datetime',
    '2026-01-15T12:01:00.000Z',
  )
  const documentBox = await page.locator('.forge-room__document').boundingBox()
  const panelBox = await panel.boundingBox()
  expect(documentBox).not.toBeNull()
  expect(panelBox).not.toBeNull()
  if (documentBox && panelBox) {
    if (mobile) expect(panelBox.y).toBeGreaterThanOrEqual(documentBox.y + documentBox.height)
    else expect(panelBox.x).toBeGreaterThanOrEqual(documentBox.x + documentBox.width)
  }
  await screenshot(page, 'room-comments.png')

  forge.mode('themed')
  await page.goto(`${read}/?public=1`)
  const heading = page.locator('.forge-panel--gallery .forge-title')
  await expect(heading).toHaveCSS('font-family', 'monospace')
  await expect(heading).toHaveCSS('font-size', '29px')
  // An older theme may set a gradient as the page background.
  await expect(page.locator('body')).toHaveCSS('background-image', /linear-gradient/)
  await noOverflow(page)
  await page.goto(catalogue)
  await expect(page.locator('.forge-content')).toHaveCSS('padding-top', '13px')
  await page.goto(`${room}?panel=comments`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('#forge-room-panel-comments')).toHaveCSS('border-inline-start-width', '5px')
  await expect(page.locator('#forge-room-panel-comments')).toHaveCSS(
    'border-inline-start-color',
    'rgb(255, 0, 0)',
  )
  await noOverflow(page)
})

test('a reader opens a grid card in the room until access is withdrawn', async ({
  page,
  forge,
}, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  const title = 'Rapport trimestriel'
  const room = `${manage}/view/rapport-t3`
  await forge.seed()
  await forge.firstUse('publisher')
  await page.goto(`${manage}/artefacts?view=grid`)
  const card = page.locator('[data-catalogue-feed="grid"] [data-artefact-id]').filter({ hasText: title })
  const open = card.locator('.forge-gallery__card')
  const details = card.locator('.forge-catalogue-actions a').last()
  await expect(open).toHaveAttribute('href', '/view/rapport-t3')
  await expect(details).toHaveAccessibleName(`${mobile ? 'Détails' : 'Details'} — ${title}`)
  await open.focus()
  await page.keyboard.press('Tab')
  await expect(card.locator('.forge-favourite')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(details).toBeFocused()
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('reader-grid.png') })

  await card.locator('.forge-favourite').click()
  await expect(card.locator('.forge-favourite')).toHaveAttribute('aria-pressed', 'true')
  expect(new URL(page.url()).pathname).toBe('/artefacts')

  await open.click()
  await expect(page).toHaveURL(room)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await expect(
    page
      .frameLocator('.forge-room__frame')
      .frameLocator('#forge-guest-artefact')
      .getByRole('heading', { name: title }),
  ).toBeVisible()
  await page.goBack()
  await expect(page.locator('[data-catalogue-feed="grid"]')).toBeVisible()
  await details.click()
  await expect(page).toHaveURL(`${room}?panel=details`)
  const facts = page.locator('#forge-room-panel-details')
  await expect(facts.locator(`a[href="${read}/a/rapport-t3/"]`)).toBeVisible()
  await expect(facts.locator('form')).toHaveCount(0)
  await page.goBack()

  // The grid stays on screen while the owner withdraws internal access.
  await forge.withdraw('rapport-t3')
  await open.click()
  await expect(page).toHaveURL(room)
  await expect(
    page.getByRole('heading', { name: mobile ? 'Page introuvable' : 'Page not found' }),
  ).toBeVisible()
  await expect(page.locator('body')).not.toContainText(title)
  await expect(page.locator('.forge-room__frame')).toHaveCount(0)
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('reader-denied.png') })
})
