import { expect, type Locator } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

// Contract version 3, where internal access follows the context: English on desktop, French on a narrow
// screen. No page asks for a collective level; each says what the context gives instead.
test('a Manager reads the inherited access, changes the rest and prepares a creation', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('inherited')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  const say = (en: string, fr: string) => (french ? fr : en)
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, animations: 'disabled' })
  const press = async (key: string, locator: Locator) => {
    await locator.focus()
    await page.keyboard.press(key)
  }
  const rule = say(
    'Internal people have the rank they currently hold',
    'Les personnes internes ont le rang qu’elles détiennent actuellement',
  )
  const levelSelect = page.locator('[name="internalAccess"], [name="fromInternalAccess"]')
  const main = page.locator('main')

  await page.goto(`${manage}/artefacts/river-atlas`)
  await expect(main).toContainText(rule)
  await expect(main).not.toContainText(say('Internal access', 'Accès interne :'))
  await expect(page.locator('dt', { hasText: say('Your inherited rank', 'Votre rang hérité') })).toBeVisible()
  const access = page.locator('.forge-detail__access')
  await focused(access.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(access.locator('select[name="visibility"]')).toBeVisible()
  await expect(levelSelect).toHaveCount(0)
  await noOverflow(page)
  await shot('detail')

  await focused(page.locator('button[value="review-groups"]'), page)
  await page.keyboard.press('Enter')
  await expect(page.locator('select[name="grant"]')).toHaveCount(2)
  await expect(main).toContainText(rule)
  await expect(main).not.toContainText('grp-hidden')
  await expect(levelSelect).toHaveCount(0)
  await focused(page.locator('select[name="visibility"]'), page)
  await noOverflow(page)
  await shot('access-edit')

  await page.locator('select[name="visibility"]').selectOption('public')
  await press('Enter', page.locator('button[value="review-access"]'))
  const effect = page.locator('.forge-table')
  await expect(effect).toContainText(say('Visibility', 'Visibilité'))
  await expect(effect).not.toContainText(say('Internal access', 'Accès interne'))
  await expect(main).toContainText(rule)
  await expect(levelSelect).toHaveCount(0)
  await focused(page.locator('button[value="access"]'), page)
  await noOverflow(page)
  await shot('access-review')

  await page.goto(`${manage}/artefacts?visibility=private`)
  await expect(page.locator('.forge-content').getByText('field-notes').first()).toBeVisible()
  await expect(main).toContainText(say('Not public, no groups', 'Non public, sans groupe'))
  await noOverflow(page)
  await shot('catalogue')

  await page.goto(`${manage}/create`)
  const radios = page.getByRole('radio')
  await expect(radios).toHaveCount(3)
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(main).toContainText(rule)
  await focused(radios.first(), page)
  await noOverflow(page)
  await shot('creation-choose')
  // The second unit cannot be opened internally: refused, and nothing is chosen instead.
  const closed = page.locator('input[value^="ctx-unit-b-"]')
  await press('Space', closed)
  await expect(closed).toBeChecked()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-notice[role="alert"]')).toContainText(
    say('you do not have the power to open it to them', 'vous n’avez pas le pouvoir de le leur ouvrir'),
  )
  await expect(radios).toHaveCount(3)
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await noOverflow(page)
  await shot('creation-refused')

  await press('Space', page.locator('input[value="ctx-unit-a"]'))
  await page.keyboard.press('Enter')
  const review = page.locator('.forge-choice__review section').nth(1)
  await expect(review).toContainText(rule)
  await expect(review).not.toContainText(say('Editor', 'Éditeur'))
  await noOverflow(page)
  await shot('creation-review')
})

test('an administrator sees what a restore brings back and why one is refused', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('inherited-admin')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  const say = (en: string, fr: string) => (french ? fr : en)
  const shot = (name: string) =>
    page.screenshot({
      path: testInfo.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
      mask: [page.locator('.forge-notice code')],
    })
  const main = page.locator('main')

  await page.goto(`${manage}/admin/deleted`)
  await expect(main).toContainText(
    say(
      'Internal people have the rank they currently hold',
      'Les personnes internes ont le rang qu’elles détiennent actuellement',
    ),
  )
  await expect(main).toContainText(say('Access inherited from its context', 'Accès hérité de son contexte'))
  await expect(main).not.toContainText(say('Internal access', 'Accès interne ('))
  const refused = page.getByRole('row').filter({ hasText: 'tide-tables' })
  await expect(refused).toContainText(say('the restore will be refused', 'la restauration sera refusée'))
  const restore = refused.locator('button[value="restore"]')
  await focused(restore, page)
  await noOverflow(page)
  await shot('trash')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-panel--error')).toContainText(
    say('This is a refusal, not an outage.', 'C’est un refus, pas une panne.'),
  )
  await noOverflow(page)
  await shot('trash-refused')
})
