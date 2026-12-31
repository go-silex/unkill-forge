import { expect, type Locator } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow, pick } from './theme-checks'

// Sharing, where internal access follows the context, with the keyboard: English on
// desktop, French on a narrow screen. No page asks for a collective level; each says what the context gives.
const document = `${manage}/artefacts/river-atlas`

test('a Manager finds a group, reviews the effect and confirms it, or is told why not', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-reduced')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const say = (en: string, fr: string) => (french ? fr : en)
  // No capture shows a link's secret.
  const shot = (name: string, target = page) =>
    target.screenshot({
      path: testInfo.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
      mask: [target.locator('.forge-notice code')],
    })
  const press = async (key: string, locator: Locator) => {
    await locator.focus()
    await page.keyboard.press(key)
  }
  const rule = say(
    'Internal people have the role they currently hold',
    'Les personnes internes ont le rôle qu’elles détiennent actuellement',
  )
  // Changing groups from the directory continues in the Share panel, beside the document.
  const main = page.locator('main:not(.forge-room__document), .forge-room__panel:not([hidden])')
  const levels = page.locator('[name="internalAccess"], [name="fromInternalAccess"]')

  // Without a power, the page says what is closed; what is open can still be reduced.
  await page.goto(document)
  await expect(page.locator('html')).toHaveAttribute('lang', french ? 'fr' : 'en')
  await expect(main).toContainText(rule)
  await expect(main).not.toContainText(say('Internal access', 'Accès interne :'))
  await expect(page.locator('dt', { hasText: say('Your role', 'Votre rôle') })).toBeVisible()
  const access = page.locator('.forge-detail__access')
  await focused(access.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(access.locator('select[name="visibility"]')).toBeVisible()
  await expect(access.locator('option[value="public"]')).toBeDisabled()
  await expect(access.locator('input[name="shareLink"]')).toHaveCount(0)
  await expect(levels).toHaveCount(0)
  await noOverflow(page)
  await shot('reduced')

  await forge.demo('delegated-sharing')
  await page.goto(document)
  await press('Enter', access.locator('summary'))
  await expect(main).not.toContainText('Harbour partners')
  await noOverflow(page)
  await shot('document')
  await press('Enter', access.locator('a[href^="/groups?artefact=river-atlas&"]'))
  await expect(page).toHaveURL((url) => url.pathname === '/groups')
  await page.locator('.forge-content input[type="search"]').focus()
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
  await expect(main).not.toContainText('grp-hidden')
  await expect(main).toContainText(rule)
  await expect(levels).toHaveCount(0)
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
  // Hidden grants go only with the checkbox, in one collective removal.
  const removal = page.locator('input[name="removeHidden"]')
  await expect(removal).not.toBeChecked()
  await contrast(page.locator('label', { has: removal }))
  await press('Space', removal)
  await expect(removal).toBeChecked()
  await noOverflow(page)
  await shot('change')
  await press('Enter', review)
  const effect = page.locator('.forge-table')
  await expect(effect).toContainText(say('Access removed', 'Accès retiré'))
  await expect(effect).toContainText(say('1 group removed', '1 groupe retiré'))
  await expect(effect).not.toContainText(say('Internal access', 'Accès interne'))
  await expect(main).toContainText(rule)
  await expect(levels).toHaveCount(0)
  await noOverflow(page)
  await shot('review')

  // The power goes between display and submission: a refusal, not an outage.
  const confirm = page.locator('button[value="access"]')
  await forge.demo('delegated-reduced')
  await press('Enter', confirm)
  await expect(page.locator('.forge-panel--error')).toContainText(
    say('This is a refusal, not an outage.', 'C’est un refus, pas une panne.'),
  )
  await noOverflow(page)
  await shot('refused')
  await forge.demo('delegated-outage')
  await page.reload()
  await expect(page.locator('.forge-panel--error')).toContainText(say('not a refusal', 'pas un refus'))
  await shot('outage')

  await forge.demo('delegated-sharing')
  await page.reload()
  await expect(page).toHaveURL((url) => url.pathname === '/view/river-atlas')
  await expect(page.locator('.forge-notice[role="status"]').first()).toBeVisible()
  await noOverflow(page)
  await shot('saved')

  await late.locator('button[value="review-access"]').click()
  await expect(late.locator('.forge-notice').first()).toContainText(
    say('Nothing was saved', 'Rien n’a été enregistré'),
  )
  await expect(late.locator('main')).toContainText('Coastal reviewers')
  await expect(late.locator('input[name="removeHidden"]')).toHaveCount(0)
  // Removed meanwhile, this group is offered again with no level chosen.
  await expect(late.locator('label', { hasText: 'Harbour partners' }).locator('select')).toHaveValue('')
  await noOverflow(late)
  await shot('changed', late)
  await late.close()
})

test('a form left open restores no value, and removing one’s own last grant lands in the catalogue', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-sharing')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const say = (en: string, fr: string) => (french ? fr : en)
  const press = async (locator: Locator) => {
    await locator.focus()
    await page.keyboard.press('Enter')
  }

  await page.goto(document)
  await page.locator('.forge-detail__access summary').click()
  await forge.tool('set_visibility', { slug: 'river-atlas', visibility: 'public' })
  await press(page.locator('.forge-detail__access button[value="review-access"]'))
  await expect(page.locator('.forge-table tbody tr').first()).toContainText(
    say('Public, unchanged', 'Public, inchangé'),
  )
  await expect(page.getByRole('status')).toContainText(
    say('These choices change nothing.', 'Ces choix ne changent rien.'),
  )
  await expect(page.locator('button[value="access"]')).toHaveCount(0)

  await page.goto(`${manage}/artefacts/shore-survey`)
  await press(page.locator('.forge-detail__access summary'))
  await press(page.locator('button[value="review-groups"]'))
  await pick(
    page,
    page.locator('label', { hasText: 'Field team' }).locator('select'),
    french ? /^Retirer/ : /^Remove/,
  )
  await press(page.locator('button[value="review-access"]'))
  await press(page.locator('button[value="access"]'))
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts')
  await expect(page.locator('.forge-notice[role="status"]')).toContainText(
    say('You no longer have access', 'Vous n’avez plus accès'),
  )
  await expect(page.locator('.forge-content')).not.toContainText('shore-survey')
  await noOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('after-own-removal.png'), fullPage: true })
})
