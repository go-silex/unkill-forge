import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

const guide = `${manage}/view/river-atlas?panel=share`

test('a delegated Manager creates, copies and revokes a share link with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-sharing')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const links = page.locator('.forge-panel-card > section', {
    has: page.locator('button[value="create-share"]'),
  })
  const notice = page.locator('.forge-notice[role="status"]')
  const label = 'Dossier de presse des itinéraires littoraux et relevés de terrain'

  await page.goto(guide)
  await focused(links.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(links.locator('input[name="key"]')).toHaveCount(0)
  await links.locator('input[name="label"]').focus()
  await page.keyboard.type(label)
  await page.keyboard.press('Enter')
  await expect(notice.locator('code')).toHaveText(/\/s\/river-atlas\/[A-Za-z0-9_-]+\/$/)
  const url = await notice.locator('code').textContent()
  await noOverflow(page)
  await shot('share-created')

  // A reload neither shows the URL again nor creates a second link.
  await page.reload()
  await expect(notice).toHaveCount(0)
  await expect(links.locator('.forge-share-links > li')).toHaveCount(1)
  expect(await page.content()).not.toContain(url)

  // Without clipboard access, the copied URL shows for manual copying.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
    document.execCommand = () => false
  })
  await focused(links.locator('button[data-copy-share]'), page)
  await page.keyboard.press('Enter')
  await expect(links.locator('.forge-copy code')).toHaveText(url ?? '')
  await noOverflow(page)
  await shot('share-copied')

  // A refusal and an outage are told apart, and neither shows a link.
  for (const [status, english, translated] of [
    [404, 'This is a refusal, not an outage', 'C’est un refus, pas une panne'],
    [503, 'This is not a refusal', 'Ce n’est pas un refus'],
    [500, 'Could not load the link', 'Impossible de récupérer le lien'],
  ] as const) {
    await page.route('**/share-links/*/copy', (route) => route.fulfill({ status }), { times: 1 })
    await links.locator('button[data-copy-share]').press('Enter')
    await expect(links.locator('.forge-copy [role="status"]')).toContainText(french ? translated : english)
    await expect(links.locator('.forge-copy code')).toBeHidden()
    await noOverflow(page)
    await shot(`share-copy-${status}`)
  }

  await focused(links.locator('a:not([target])'), page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((address) =>
    address.pathname.startsWith('/artefacts/river-atlas/share-links/'),
  )
  await expect(page.locator('h1')).toHaveText(label)
  await noOverflow(page)
  await shot('share-statistics')
  await page.goto(guide)

  // The confirmation opens on Cancel; the number it names is the one it submits.
  const revokeAll = links.locator('.forge-action', { has: page.locator('button[value="revoke-all"]') })
  await focused(revokeAll.locator('button[popovertarget]').first(), page)
  await page.keyboard.press('Enter')
  const dialog = page.locator('[role="alertdialog"]:popover-open')
  await expect(dialog.getByRole('button', { name: french ? 'Annuler' : 'Cancel' })).toBeFocused()
  await noOverflow(page)
  await shot('share-revoke-all')
  await dialog.locator('button[value="revoke-all"]').focus()
  await page.keyboard.press('Enter')
  await expect(notice).toContainText(french ? 'ont été désactivés' : 'share links disabled')
  await expect(links.locator('.forge-share-links')).toHaveCount(0)
})

test('a delegated administrator manages short links and redirects with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated-admin')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const notice = page.locator('.forge-notice[role="status"]')
  const cancel = french ? 'Annuler' : 'Cancel'
  const confirmed = page.locator('[role="alertdialog"]:popover-open')
  const destination = 'https://example.com/programme/itineraires-littoraux-et-releves-de-terrain'

  await page.goto(`${manage}/links`)
  await expect(page.locator('html')).toHaveAttribute('lang', french ? 'fr' : 'en')
  await page.locator('input[name="code"]').focus()
  await page.keyboard.type('Press-kit')
  await page.locator('.forge-content input[name="target"]').focus()
  await page.keyboard.type(destination)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/links/Press-kit')
  await expect(notice).toHaveText(french ? 'Lien court créé.' : 'Short link created.')
  await noOverflow(page)
  await shot('short-link')

  // A page left open on a deleted link changes nothing.
  const stale = await page.context().newPage()
  await stale.goto(`${manage}/links/Press-kit`)
  await focused(page.locator('.forge-action:has(button[value="delete"]) button[popovertarget]').first(), page)
  await page.keyboard.press('Enter')
  await expect(confirmed.getByRole('button', { name: cancel })).toBeFocused()
  await noOverflow(page)
  await shot('short-link-delete')
  await confirmed.locator('button[value="delete"]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/links')
  await expect(notice).toHaveText(french ? 'Lien court supprimé.' : 'Short link deleted.')
  await stale.locator('input[name="target"]').fill('https://example.org/')
  await stale.locator('input[name="target"]').press('Enter')
  await expect(stale.locator('h1')).toBeVisible()
  await expect(stale.locator('input[name="target"]')).toHaveCount(0)
  await noOverflow(stale)
  await stale.close()

  await page.goto(`${manage}/admin/redirects`)
  await page.locator('input[name="fromPrefix"]').first().focus()
  await page.keyboard.type('/a/itineraires-littoraux-2025/')
  await page.locator('input[name="toPrefix"]').focus()
  await page.keyboard.type('/a/field-notes/')
  await page.keyboard.press('Enter')
  await expect(notice).toHaveText(french ? 'Redirection enregistrée.' : 'Redirect saved.')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(1)
  await noOverflow(page)
  await shot('redirects')
  await focused(page.locator('.forge-table button[popovertarget]').first(), page)
  await page.keyboard.press('Enter')
  await expect(confirmed.getByRole('button', { name: cancel })).toBeFocused()
  await noOverflow(page)
  await shot('redirect-remove')
  await confirmed.locator('button[value="remove"]').focus()
  await page.keyboard.press('Enter')
  await expect(notice).toHaveText(french ? 'Redirection supprimée.' : 'Redirect removed.')
  await expect(page.locator('.forge-table')).toHaveCount(0)
})
