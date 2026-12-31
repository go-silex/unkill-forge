import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

// Recovery under contract version 2: a global administrator finds a detached owner, may not take the
// document outside their own contexts, and gives it to someone the application confirms.
test('an administrator recovers a document with the keyboard, without taking it for themselves', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('contextual-admin')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, animations: 'disabled' })
  const notice = page.locator('.forge-notice[role="status"]')
  const row = (slug: string) => page.locator('.forge-table tbody tr', { hasText: slug })
  const needed = french ? 'À remplacer' : 'Needs a new owner'

  await page.goto(`${manage}/admin/owners`)
  await expect(page.locator('h1')).toHaveText(french ? 'Propriétaires des documents' : 'Document owners')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(4)
  await expect(row('coastal-survey')).toContainText(needed)
  await expect(row('trail-atlas')).toContainText(french ? 'Peut le posséder' : 'Can own it')
  await expect(row('old-map').locator('a[href$="/owner"]')).toHaveCount(0)
  await contrast(row('coastal-survey').locator('code').filter({ visible: true }))
  await expect(row('coastal-survey').locator('a[href$="/owner"]')).toBeInViewport({ ratio: 1 })
  await noOverflow(page)
  await shot('recovery')

  const choose = row('coastal-survey').locator('a[href$="/owner"]')
  await choose.focus()
  await focused(choose, page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/coastal-survey/owner')
  const rows = page.locator('.forge-table tbody tr')
  await expect(rows).toHaveCount(2)
  await noOverflow(page)
  await shot('recipients')

  const dialog = page.locator('.forge-sheet:popover-open')
  await page.locator('.forge-panel-card').getByRole('button').first().focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await noOverflow(page)
  await shot('take-confirmation')
  await dialog.locator('button[value="recover"]').focus()
  await page.keyboard.press('Enter')
  await expect(notice).toHaveText(
    french
      ? 'Cette personne ne peut pas recevoir l’artefact. Son propriétaire n’a pas changé.'
      : 'This person cannot receive the artefact. Its owner has not changed.',
  )
  await shot('refused')

  const search = page.locator('.forge-content input[type="search"]:not([data-forge-search])')
  await search.focus()
  await page.keyboard.type('sam')
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(1)
  await rows.first().getByRole('button').first().focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('Sam Rivière-Montgomery')
  await noOverflow(page)
  await shot('confirmation')
  await dialog.locator('button[value="transfer"]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/coastal-survey')
  await expect(notice).toHaveText(french ? 'Propriété transférée.' : 'Ownership transferred.')
  await noOverflow(page)
  await shot('transferred')

  await page.goto(`${manage}/admin/owners`)
  await expect(row('coastal-survey')).not.toContainText(needed)
  await shot('recovered')

  // An outage says nothing about any owner.
  await forge.demo('contextual-outage')
  const response = await page.goto(`${manage}/admin/owners`)
  expect(response?.status()).toBe(503)
  await expect(page.locator('body')).not.toContainText(needed)
  await noOverflow(page)
  await shot('outage')
})
