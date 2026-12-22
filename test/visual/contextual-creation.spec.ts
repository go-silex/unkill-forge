import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

const form = `${manage}/create`

test('a person prepares a creation choice with the keyboard, and a withdrawn choice is never replaced', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('contextual')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const radios = page.getByRole('radio')
  const submit = page.locator('.forge-choice button[type="submit"]')
  const alert = page.locator('.forge-notice[role="alert"]')

  await page.goto(form)
  await expect(page.locator('h1')).toHaveText(
    french ? 'Préparer un nouveau document' : 'Prepare a new document',
  )
  await expect(radios).toHaveCount(3)
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await noOverflow(page)
  await shot('choose')
  // Without a choice, the browser keeps the form and asks for one.
  await submit.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('h1')).toHaveText(
    french ? 'Préparer un nouveau document' : 'Prepare a new document',
  )

  await focused(radios.first(), page)
  await page.keyboard.press('ArrowDown')
  await expect(radios.nth(1)).toBeChecked()
  await contrast(page.locator('.forge-choice fieldset > p'))
  await shot('chosen')
  await page.keyboard.press('Enter')
  await expect(page.locator('h1')).toHaveText(french ? 'Vérifier votre choix' : 'Review your choice')
  const review = page.locator('.forge-choice__review')
  await expect(review.locator('section').first().locator('code')).toHaveText('ctx-unit-a')
  await expect(review.locator('section').nth(1)).toContainText(
    french ? 'Accès interne : Éditeur' : 'Internal access: Editor',
  )
  await expect(review.locator('pre')).toContainText('ctx-unit-a')
  await noOverflow(page)
  await shot('review')

  // Another choice starts from nothing: the last one is not remembered.
  await page
    .getByRole('link', { name: french ? 'Choisir un autre contexte' : 'Choose another context' })
    .focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await radios.nth(2).focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')
  await expect(review.locator('section').nth(1)).toContainText(
    french ? 'Accès interne : aucun' : 'Internal access: none',
  )
  await noOverflow(page)
  await shot('review-restricted')

  // The first unit is withdrawn while the form is open.
  await page.goto(form)
  await forge.demo('contextual-withdrawn')
  await radios.nth(1).focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')
  await expect(alert).toContainText(french ? 'Aucun autre n’a été choisi' : 'Nothing else was chosen')
  await expect(radios).toHaveCount(1)
  await expect(radios).not.toBeChecked()
  await noOverflow(page)
  await shot('withdrawn')

  await page.goto(form)
  await expect(radios).toBeChecked()
  await expect(page.locator('.forge-notice[role="status"]')).toContainText(
    french ? 'une seule unité' : 'only one unit',
  )
  await shot('automatic')
  const cancelled = async () => {
    await page.getByRole('link', { name: french ? 'Annuler' : 'Cancel', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('h1')).toHaveText(french ? 'Préparation annulée' : 'Preparation cancelled')
  }
  await cancelled()
  await noOverflow(page)
  await shot('cancelled')
  await page.locator('.forge-content .forge-page-link').focus()
  await page.keyboard.press('Enter')
  await submit.focus()
  await page.keyboard.press('Enter')
  await expect(review).toBeVisible()
  await cancelled()

  await forge.demo('contextual-none')
  await page.goto(form)
  await expect(alert).toContainText(french ? 'dans aucun contexte' : 'in any context')
  await expect(page.locator('.forge-choice')).toHaveCount(0)
  await shot('none')

  await forge.demo('contextual-outage')
  await page.goto(form)
  await expect(radios).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText(french ? 'dans aucun contexte' : 'in any context')
  await shot('outage')
})
