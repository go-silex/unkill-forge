import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow, pick } from './theme-checks'

// Sharing under contract version 2, with the keyboard: English on desktop, French on a narrow screen.
test('a Manager finds a group, reviews the effect and confirms it, or is told why not', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('contextual-reduced')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  const say = (en: string, fr: string) => (french ? fr : en)
  // No capture shows a link's secret.
  const shot = (name: string, target = page) =>
    target.screenshot({
      path: testInfo.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
      mask: [target.locator('.forge-notice code')],
    })
  const press = async (key: string, locator = page.locator(':focus')) => {
    await locator.focus()
    await page.keyboard.press(key)
  }
  const document = `${manage}/artefacts/river-atlas`

  // Without a power, the page says what is closed; what is open can still be reduced.
  await page.goto(document)
  const access = page.locator('.forge-detail__access')
  await focused(access.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(access.locator('option[value="public"]')).toBeDisabled()
  await expect(access.locator('select[name="internalAccess"] option[value="manager"]')).toBeDisabled()
  await expect(access.locator('select[name="internalAccess"] option[value="none"]')).toBeEnabled()
  await expect(access.locator('input[name="shareLink"]')).toHaveCount(0)
  await noOverflow(page)
  await shot('reduced')

  await forge.demo('contextual-sharing')
  await page.goto(document)
  await press('Enter', access.locator('summary'))
  await expect(page.locator('main')).not.toContainText('Harbour partners')
  await noOverflow(page)
  await shot('document')
  await press('Enter', access.locator('a[href^="/groups?artefact=river-atlas&"]'))
  await expect(page).toHaveURL((url) => url.pathname === '/groups')
  await page.locator('.forge-content input[type="search"]:not([data-forge-search])').focus()
  await page.keyboard.type('reviewers')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(2)
  await expect(page.locator('button[value="review-groups"]')).toHaveCount(1)
  await noOverflow(page)
  await shot('groups')

  await focused(page.locator('button[value="review-groups"]'), page)
  await page.keyboard.press('Enter')
  const rows = page.locator('select[name="grant"]')
  await expect(rows).toHaveCount(3)
  await expect(page.locator('main')).not.toContainText('grp-hidden')
  // A second tab keeps this page, to submit it once the audience has changed.
  const late = await page.context().newPage()
  await late.goto(document)
  await late.locator('.forge-detail__access summary').click()
  await late.locator('button[value="review-groups"]').click()
  await expect(late.locator('select[name="grant"]')).toHaveCount(2)

  const review = page.locator('button[value="review-access"]')
  const group = (name: string) => page.locator('label', { hasText: name }).locator('select')
  await press('Enter', review)
  await expect(group('Coastal reviewers')).toBeFocused()
  await pick(page, group('Coastal reviewers'), say('Reader', 'Lecteur'))
  await pick(page, group('Harbour partners'), french ? /^Retirer/ : /^Remove/)
  await press('Space', page.locator('input[name="shareLink"]'))
  await noOverflow(page)
  await shot('change')
  await press('Enter', review)
  const effect = page.locator('.forge-table')
  await expect(effect).toContainText(say('Access removed', 'Accès retiré'))
  await noOverflow(page)
  await shot('review')

  // The power goes between display and submission: a refusal, not an outage.
  const confirm = page.locator('button[value="access"]')
  await forge.demo('contextual-reduced')
  await press('Enter', confirm)
  await expect(page.locator('.forge-panel--error')).toContainText(
    say('This is a refusal, not an outage.', 'C’est un refus, pas une panne.'),
  )
  await noOverflow(page)
  await shot('refused')
  await forge.demo('contextual-outage')
  await page.reload()
  await expect(page.locator('.forge-panel--error')).toContainText(say('not a refusal', 'pas un refus'))
  await shot('outage')

  await forge.demo('contextual-sharing')
  await page.reload()
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/river-atlas')
  await expect(page.locator('.forge-notice[role="status"]').first()).toBeVisible()
  await noOverflow(page)
  await shot('saved')

  await late.locator('button[value="review-access"]').click()
  await expect(late.locator('.forge-notice').first()).toContainText(
    say('Nothing was saved', 'Rien n’a été enregistré'),
  )
  await expect(late.locator('main')).toContainText('Coastal reviewers')
  // Removed meanwhile, this group is offered again with no level chosen.
  await expect(late.locator('label', { hasText: 'Harbour partners' }).locator('select')).toHaveValue('')
  await noOverflow(late)
  await shot('changed', late)
  await late.close()
})

test('the trash says what a restore brings back and what refuses it', async ({ page, forge }, testInfo) => {
  await forge.demo('contextual-admin')
  forge.mode('contextual')
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  await page.goto(`${manage}/admin/deleted`)
  await expect(page.locator('main')).toContainText(
    french ? 'La restauration rétablit' : 'Restoring brings back',
  )
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('trash.png'), fullPage: true, animations: 'disabled' })
})
