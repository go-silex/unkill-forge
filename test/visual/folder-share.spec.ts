import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

type Forge = { mode(mode: 'folders'): void; demo(sample: 'facets'): Promise<void> }

// The folder of a client, linked to a group of its own.
async function linkedFolder(page: Page, forge: Forge) {
  forge.mode('folders')
  await forge.demo('facets')
  await page.goto(`${manage}/groups`)
  await page
    .getByRole('button', { name: /^(Create group|Créer un groupe|Créer le groupe)$/ })
    .first()
    .click()
  const sheet = page.getByRole('dialog')
  await sheet.locator('[name="name"]').fill('Acme Holding')
  await sheet.locator('[name="slug"]').fill('acme-people')
  await sheet.locator('[name="affiliation"]').selectOption('external')
  await sheet.locator('button[type="submit"]').click()
  await page.goto(`${manage}/admin/folders`)
  const added = page.locator('.forge-admin-panel form')
  await added.locator('[name="tag"]').fill('client-acme')
  await added.locator('[name="name"]').fill('Acme')
  await added.locator('[name="group"]').selectOption({ label: 'Acme Holding · acme-people' })
  await added.locator('button[type="submit"]').click()
  await page.goto(`${manage}/artefacts?facet=client-acme`)
}

// Chooses from the keyboard alone, up to the review.
async function reviewed(page: Page) {
  await page.getByRole('link', { name: /^(Share with the client|Partager avec le client)$/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-title')).toHaveText(/^(Share with|Partager avec) Acme Holding$/)
  const boxes = page.getByRole('checkbox')
  await expect(boxes).toHaveCount(2)
  for (const box of await boxes.all()) await expect(box).not.toBeChecked()
  await boxes.first().focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  for (const box of await boxes.all()) await expect(box).toBeChecked()
}
const review = (page: Page) => page.getByRole('button', { name: /^(Review|Vérifier)$/ })
const confirm = (page: Page) =>
  page.getByRole('button', { name: /^(Share 2 documents with|Partager 2 documents avec) Acme Holding$/ })

test('documents go from a folder to its client after a review', async ({ page, forge }, testInfo) => {
  const shot = async (name: string) => {
    await noOverflow(page)
    await readyForCapture(page)
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  }
  await linkedFolder(page, forge)
  await reviewed(page)
  await shot('share-choice')
  await review(page).click()
  await expect(page.locator('.forge-title')).toHaveText(/Acme Holding ?\?$/)
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await shot('share-review')
  await confirm(page).click()
  await expect(page.locator('tbody td')).toHaveText([/^(Shared|Partagé)$/, /^(Shared|Partagé)$/])
  await shot('share-result')

  await page.getByRole('link', { name: /^(Back to the folder|Retour au dossier)$/ }).click()
  await page.getByRole('link', { name: /^(Preview as the client|Aperçu côté client)$/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.locator('main')).toContainText(/This is a preview|Ceci est un aperçu/)
  await shot('client-preview')
  await page.getByRole('link', { name: /^(Leave the preview|Quitter l’aperçu)$/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/artefacts?facet=client-acme`)
  await shot('folder-actions')
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('the keyboard is enough to choose, review and confirm', async ({ page, forge }) => {
    await linkedFolder(page, forge)
    await reviewed(page)
    await review(page).focus()
    await page.keyboard.press('Enter')
    await confirm(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('tbody td')).toHaveText([/^(Shared|Partagé)$/, /^(Shared|Partagé)$/])
  })
})
