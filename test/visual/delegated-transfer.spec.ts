import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

// Recovery: a global administrator finds a detached owner, may not take the
// document outside their own contexts, and gives it to someone the application confirms.
test('an administrator recovers a document with the keyboard, without taking it for themselves', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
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
  // The reference appears only for an owner without a name to show.
  await expect(row('coastal-survey').locator('code')).toHaveCount(0)
  await contrast(row('old-map').locator('code').filter({ visible: true }))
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
      ? 'Cette personne ne peut pas recevoir le document. Son propriétaire n’a pas changé.'
      : 'This person cannot receive the document. Its owner has not changed.',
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
  await forge.demo('delegated-outage')
  const response = await page.goto(`${manage}/admin/owners`)
  expect(response?.status()).toBe(503)
  await expect(page.locator('body')).not.toContainText(needed)
  await noOverflow(page)
  await shot('outage')
})

test('the trash says what a restore brings back and why one is refused', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const say = (en: string, fr: string) => (french ? fr : en)
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, animations: 'disabled' })
  const main = page.locator('main')

  await page.goto(`${manage}/admin/deleted`)
  await expect(main).toContainText(say('Restoring brings back', 'La restauration rétablit'))
  await expect(main).toContainText(
    say(
      'Internal people have the role they currently hold',
      'Les personnes internes ont le rôle qu’elles détiennent actuellement',
    ),
  )
  await expect(main).toContainText(say('Access inherited from its context', 'Accès hérité de son contexte'))
  await expect(main).not.toContainText(say('Internal access', 'Accès interne ('))
  await expect(page.locator('a[href="/admin/members"]')).toHaveCount(0)
  // The administrator holds no power in this document's context.
  const refused = page.getByRole('row').filter({ hasText: 'tide-tables' })
  await expect(refused).toContainText(say('the restore will be refused', 'la restauration sera refusée'))
  await focused(refused.locator('button[value="restore"]'), page)
  await noOverflow(page)
  await shot('trash')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-panel--error')).toContainText(
    say('This is a refusal, not an outage.', 'C’est un refus, pas une panne.'),
  )
  await noOverflow(page)
  await shot('trash-refused')
})
