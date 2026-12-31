import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

// An existing document under contract version 3, for its owner and once they left its context.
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
  const card = page.locator('main a[href="/artefacts/field-notes"]').first()
  await expect(card).toBeVisible()
  await expect(page.locator('main')).toContainText(
    french ? 'Non public, sans groupe' : 'Not public, no groups',
  )
  await expect(page.locator('nav a[href="/groups"]')).toHaveCount(0)
  await expect(page.locator('[formaction="/groups"]')).toHaveCount(0)
  await noOverflow(page)
  await shot('catalogue')

  await page.goto(`${manage}/artefacts/field-notes`)
  await expect(page.locator('.forge-detail__meta').first()).toContainText(
    french ? 'sans groupe' : 'no groups',
  )
  await expect(page.locator('input[value="create-share"]')).toHaveCount(0)
  const settings = page.locator('summary', { hasText: french ? 'Réglages avancés' : 'Advanced settings' })
  await settings.focus()
  await focused(settings, page)
  await page.keyboard.press('Enter')
  await expect(page.locator('input[name="tags"]')).toBeVisible()
  await expect(page.locator('a[href="/artefacts/field-notes/owner"]')).toBeVisible()
  await noOverflow(page)
  await shot('owner')

  await page.goto(`${manage}/account`)
  await expect(page.locator('.forge-facts')).toBeVisible()
  await expect(page.locator('.forge-facts dt')).toHaveCount(4)
  await noOverflow(page)
  await shot('account')

  await forge.demo('delegated-detached')
  await page.goto(`${manage}/artefacts`)
  await expect(page.locator('main a[href="/artefacts/field-notes"]')).toHaveCount(0)
  const response = await page.goto(`${manage}/artefacts/field-notes`)
  expect(response?.status()).toBe(404)
  await noOverflow(page)
  await shot('detached')
})
