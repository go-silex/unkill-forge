import { expect, type Locator } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow } from './theme-checks'

test('an administrator manages the sharing group and reads each decision with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  const french = testInfo.project.name === 'mobile'
  const shot = async (name: string) => {
    await noOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  }
  const press = async (control: Locator, key = 'Enter') => {
    await control.focus()
    await expect(control).toBeFocused()
    await page.keyboard.press(key)
  }
  const policy = page.locator('.forge-notice')
  const main = page.locator('main')
  const missing = french
    ? 'Sans l’autorisation de partage externe'
    : 'Without the External sharing capability'

  await page.goto(`${manage}/groups`)
  await expect(main).toContainText(french ? 'n’est pas restreint' : 'is not restricted')
  await shot('groups-off')
  forge.mode('sharing')
  await page.goto(`${manage}/groups`)
  await expect(policy).toContainText(french ? 'aucun groupe désigné' : 'no designated group')
  await shot('groups-no-group')

  forge.mode('default')
  await forge.demo('sharing')
  forge.mode('sharing')
  await page.goto(`${manage}/artefacts/plan`)
  await expect(main).toContainText(missing)
  await shot('artefact-without-capability')
  await press(page.locator('details:has(button[value="create-share"]) > summary'))
  await press(page.locator('button[value="create-share"]'))
  await expect(page.locator('body')).toContainText(
    french ? 'Cette action ouvrirait un nouvel accès externe' : 'This would open new external access',
  )
  await shot('refused')

  await page.goto(`${manage}/groups`)
  await expect(policy).toContainText(french ? 'Personne ne peut' : 'Nobody can')
  await press(policy.getByRole('link'))
  await expect(policy).toContainText(french ? 'groupe désigné' : 'designated External sharing group')
  await shot('group')
  const add = page.locator('.forge-action').filter({ has: page.locator('button[value="add-member"]') })
  await press(add.locator('button[popovertarget]').first())
  const person = add.locator('select[name="memberId"]')
  await press(person, 'L')
  await expect(person).not.toHaveValue('')
  await press(add.locator('button[value="add-member"]'))
  await expect(page.locator('#members')).toContainText('Léa Martin')

  await page.goto(`${manage}/groups`)
  await expect(policy).toContainText(french ? '1 personne peut' : '1 person can')
  await shot('groups-enabled')
  await page.goto(`${manage}/artefacts/plan`)
  await expect(main).not.toContainText(missing)
  await shot('artefact-with-capability')
  await press(page.locator('details:has(button[value="create-share"]) > summary'))
  await press(page.locator('button[value="create-share"]'))
  await expect(page.locator('.forge-share-links li')).toHaveCount(1)
})
