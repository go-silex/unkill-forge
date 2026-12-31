import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

test('a global administrator selects one person, cancels, then ends their access with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const posts: string[] = []
  page.on('request', (request) => request.method() === 'POST' && posts.push(request.url()))

  await page.goto(`${manage}/admin/deleted`)
  await page.locator('.forge-breadcrumb a').click()
  await expect(page).toHaveURL(`${manage}/admin`)
  await noOverflow(page)
  await shot('administration')
  await page.locator('.forge-places a[href="/admin/access-reset"]').click()
  await expect(page.locator('h1')).toHaveText(french ? 'Réinitialiser les accès' : 'Reset access')
  await noOverflow(page)
  await shot('empty')

  const subject = page.getByLabel(french ? 'Identifiant de la personne' : 'Identifier of the person')
  await subject.fill('Camille Moreau')
  await page.keyboard.press('Enter')
  await expect(page.locator('main .forge-notice')).toContainText(
    french ? 'exactement cet identifiant' : 'exactly this identifier',
  )
  await expect(page.locator('button[value="reset"]')).toHaveCount(0)
  await noOverflow(page)
  await shot('unknown')

  await subject.fill('user-2001')
  await page.keyboard.press('Enter')
  const target = page.locator('.forge-panel-card')
  for (const shown of ['Camille Moreau', 'user-2001', 'camille@forge.example', 'forge-example-v3'])
    await expect(target).toContainText(shown)
  await contrast(page.locator('#reset-subject-hint'))
  await noOverflow(page)
  await shot('target')

  const open = target.locator('.forge-action > button')
  const dialog = page.locator('.forge-sheet:popover-open')
  await focused(open, page)
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('user-2001')
  await noOverflow(page)
  await shot('confirmation')
  // Cancel has the initial focus and sends nothing.
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(posts).toEqual([])

  await open.focus()
  await page.keyboard.press('Enter')
  await dialog.locator('button[value="reset"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('main .forge-notice[role="status"]')).toContainText(
    french
      ? 'Tous les accès existants de user-2001 ont pris fin.'
      : 'All existing access has ended for user-2001.',
  )
  expect(posts).toHaveLength(1)
  await noOverflow(page)
  await shot('done')
})
