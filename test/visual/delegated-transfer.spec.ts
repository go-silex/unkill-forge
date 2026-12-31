import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

const guide = `${manage}/artefacts/field-guide`

test('a delegated administrator transfers a document with the keyboard, then manages the trash and tokens', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const notice = page.locator('.forge-notice[role="status"]')

  await page.goto(guide)
  await focused(
    page.locator('.forge-detail details', { has: page.locator('a[href$="/owner"]') }).locator('> summary'),
    page,
  )
  await page.keyboard.press('Enter')
  const link = page.locator('a[href="/artefacts/field-guide/owner"]')
  await expect(link).toHaveText(french ? 'Transférer la propriété' : 'Transfer ownership')
  await noOverflow(page)
  await shot('detail')
  await link.focus()
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/field-guide/owner')
  const rows = page.locator('.forge-table tbody tr')
  await expect(rows).toHaveCount(3)
  await contrast(rows.first().locator('code'))
  await noOverflow(page)
  await shot('recipients')
  const search = page.locator('.forge-content input[type="search"]:not([data-forge-search])')
  await search.focus()
  await page.keyboard.type('sam')
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(1)

  const transfer = async () => {
    await rows.first().getByRole('button').first().focus()
    await page.keyboard.press('Enter')
    const dialog = page.locator('.forge-sheet:popover-open')
    await expect(dialog).toBeVisible()
    await noOverflow(page)
    return dialog
  }
  // Someone no longer eligible: a neutral refusal, and the document keeps its owner.
  const refused = await transfer()
  await shot('confirmation')
  await refused.locator('button[value="transfer"]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/field-guide/owner')
  await expect(notice).toHaveText(
    french
      ? 'Cette personne ne peut pas recevoir l’artefact. Son propriétaire n’a pas changé.'
      : 'This person cannot receive the artefact. Its owner has not changed.',
  )
  await shot('refused')

  await search.focus()
  await page.keyboard.type('camille')
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(1)
  await (await transfer()).locator('button[value="transfer"]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/field-guide')
  await expect(notice).toHaveText(french ? 'Propriété transférée.' : 'Ownership transferred.')
  await shot('transferred')

  await page.goto(`${manage}/admin/deleted`)
  await expect(page.locator('a[href="/admin/members"]')).toHaveCount(0)
  await noOverflow(page)
  await shot('trash')
  await page.goto(`${manage}/tokens`)
  await expect(page.locator('.forge-account__role')).toHaveCount(0)
  await noOverflow(page)
  await shot('tokens')
})
