import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

// An existing document, for its owner and once they left its context.
test('shows an owner only the controls their facts decide, and nothing once detached', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-owner')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, animations: 'disabled' })

  await page.goto(`${manage}/artefacts?visibility=private`)
  const card = page.locator('main a[href="/view/field-notes"]').first()
  await expect(card).toBeVisible()
  await expect(page.locator('main')).toContainText(
    french ? 'Non public, sans groupe' : 'Not public, no groups',
  )
  await expect(page.locator('nav a[href="/groups"]')).toHaveCount(0)
  await expect(page.locator('[formaction="/groups"]')).toHaveCount(0)
  await noOverflow(page)
  await shot('catalogue')

  // The address of the former page leads to the Details panel.
  await page.goto(`${manage}/artefacts/field-notes`)
  await expect(page).toHaveURL(`${manage}/view/field-notes?panel=details`)
  await expect(page.locator('.forge-room__access')).toContainText(french ? 'sans groupe' : 'no groups')
  await expect(page.locator('input[value="create-share"]')).toHaveCount(0)
  const settings = page.locator('summary', { hasText: french ? 'Réglages avancés' : 'Advanced settings' })
  await settings.focus()
  await focused(settings, page)
  await page.keyboard.press('Enter')
  await expect(page.locator('input[name="tags"]')).toBeVisible()
  await expect(page.locator('a[href="/artefacts/field-notes/owner?panel=details"]')).toBeVisible()
  await expect(page.locator('dt', { hasText: french ? 'Votre rôle' : 'Your role' })).toBeVisible()
  await noOverflow(page)
  await shot('owner')

  await page.goto(`${manage}/account`)
  await expect(page.locator('.forge-facts')).toBeVisible()
  await expect(page.locator('.forge-facts dt')).toHaveCount(4)
  await noOverflow(page)
  await shot('account')

  await forge.demo('delegated-detached')
  await page.goto(`${manage}/artefacts`)
  await expect(page.locator('main a[href="/view/field-notes"]')).toHaveCount(0)
  const response = await page.goto(`${manage}/view/field-notes?_forge_room=1&panel=details`)
  expect(response?.status()).toBe(404)
  await noOverflow(page)
  await shot('detached')

  // Signing in on the way keeps the anchor, which the way back then carries to the Share panel.
  await page.goto(`${manage}/login?return=/artefacts/field-notes#access`)
  await expect(page.locator('a[href*="/login/"]').first()).toHaveAttribute(
    'href',
    /\?return=%2Fartefacts%2Ffield-notes%23access$/,
  )
})
