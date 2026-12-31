import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

test('a scoped administrator reads their rights, then revokes one connection with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-scoped')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })

  await page.goto(`${manage}/account`)
  const facts = page.locator('.forge-facts')
  await expect(page.locator('h1')).toHaveText(french ? 'Vos droits' : 'Your access')
  // Groups and scopes are counted, never named: this page has no context to describe them in.
  await expect(facts.locator('dd').last()).toContainText(french ? '2 de plus' : '2 more')
  await expect(facts).not.toContainText('grp-')
  await expect(facts).not.toContainText(french ? 'Administrateur global' : 'Global administrator')
  await contrast(facts.locator('.forge-admin-meta').first())
  await noOverflow(page)
  await shot('scoped-access')

  // The menu leads to the connections, listed apart from the tokens.
  if (french) {
    await focused(page.locator('.forge-drawer > summary'), page)
    await page.keyboard.press('Enter')
  }
  await focused(page.locator('.forge-account__trigger:visible'), page)
  await page.keyboard.press('Enter')
  const entry = page.locator('.forge-account-menu:popover-open a[href="/connections"]')
  await expect(entry).toHaveText(french ? 'Vos connexions' : 'Your connections')
  await shot('menu')
  await entry.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/connections`)
  const rows = page.locator('.forge-table tbody tr')
  await expect(rows).toHaveCount(2)
  await expect(page.locator('.forge-account__role')).toHaveCount(0)
  await noOverflow(page)
  await expect(rows.first()).toContainText(
    french ? 'Elle a peut-être déjà pris fin.' : 'It may already have ended.',
  )
  await shot('connections')
  await focused(rows.first().getByRole('button').first(), page)
  await page.keyboard.press('Enter')
  const dialog = page.locator('.forge-sheet:popover-open')
  await expect(dialog).toBeVisible()
  const authorized = await rows.first().locator('time').first().textContent()
  expect(authorized).toMatch(/\d\d:\d\d:\d\d/)
  await expect(dialog).toContainText(authorized ?? '')
  await noOverflow(page)
  await shot('confirmation')
  await dialog.locator('button[value="revoke"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-notice[role="status"]')).toHaveText(
    french ? 'Connexion révoquée.' : 'Connection revoked.',
  )
  await expect(rows).toHaveCount(1)
  await page.goto(`${manage}/tokens`)
  await expect(page.locator('.forge-account__role')).toHaveCount(0)
  await noOverflow(page)
  await shot('tokens')
})

test('a global administrator sees that rank and its source', async ({ page, forge }, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  await page.goto(`${manage}/account`)
  await expect(page.locator('.forge-facts')).toContainText(
    french ? 'Administrateur global' : 'Global administrator',
  )
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('global-access.png'), fullPage: true })
})

test('an external member sees their rights, and a refusal that still leads to their connections', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-external')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const facts = page.locator('.forge-facts')
  await page.goto(`${manage}/account`)
  await expect(facts).toContainText(french ? 'Externe' : 'External')
  await expect(facts.locator('dd').last()).toContainText(french ? '1 de plus' : '1 more')
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('member-access.png'), fullPage: true })
  await page.goto(`${manage}/admin/deleted`)
  await expect(page.locator('main')).toContainText(french ? 'C’est un refus' : 'This is a refusal')
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('refused.png'), fullPage: true })
  await focused(page.locator('a[href="/connections"]'), page)
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(2)
})

test('an outage says so, and leaves revocation available with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  // Signed in while the application answered, then it goes down.
  await forge.demo('delegated-scoped')
  await forge.demo('delegated-outage')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  await page.goto(`${manage}/artefacts`)
  await expect(page.locator('main')).toContainText(french ? 'Ce n’est pas un refus' : 'This is not a refusal')
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('unavailable.png'), fullPage: true })
  await focused(page.locator('a[href="/connections"]'), page)
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(2)
})
