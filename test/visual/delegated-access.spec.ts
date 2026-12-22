import { expect, type Locator, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { contrast, focused, noOverflow } from './theme-checks'

const guide = `${manage}/artefacts/field-guide`

// Moves a focused native select to an option with the keyboard alone.
async function pick(page: Page, select: Locator, label: string | RegExp) {
  await select.focus()
  const steps = await select.evaluate(
    (element, wanted) => {
      const { options, selectedIndex } = element as HTMLSelectElement
      const pattern = new RegExp(wanted.source, wanted.flags)
      return Array.from(options).findIndex(({ text }) => pattern.test(text)) - selectedIndex
    },
    label instanceof RegExp ? { source: label.source, flags: label.flags } : { source: label, flags: '' },
  )
  for (let step = 0; step < Math.abs(steps); step++)
    await page.keyboard.press(steps > 0 ? 'ArrowDown' : 'ArrowUp')
  await expect(select.locator('option:checked')).toHaveText(label)
}

test('a delegated Manager finds a group and saves the audience with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })

  await page.goto(guide)
  await expect(page.locator('html')).toHaveAttribute('lang', french ? 'fr' : 'en')
  const access = page.locator('.forge-detail__access')
  const summary = access.locator('summary')
  await focused(summary, page)
  await page.keyboard.press('Enter')
  await expect(access.locator('select[name="grant"]')).toHaveCount(3)
  await expect(page.locator('.forge-detail')).not.toContainText('grp-hidden')
  await noOverflow(page)
  await shot('audience')

  // Finding a group is another page and grants nothing.
  await focused(access.getByRole('link'), page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/groups')
  const search = page.locator('.forge-content input[type="search"]')
  await search.focus()
  await page.keyboard.type('reviewers')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(2)
  await noOverflow(page)
  await shot('directory')
  await page.getByRole('link', { name: 'Partner reviewers' }).focus()
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL((url) => url.pathname === '/artefacts/field-guide')
  await expect(access).toHaveAttribute('open')
  const rows = access.locator('select[name="grant"]')
  await expect(rows).toHaveCount(4)
  const partner = access.locator('label', { hasText: 'Partner reviewers' }).locator('select')
  const save = access.locator('button[value="access"]')
  // Without a level, the browser keeps the form open and focuses the choice.
  await save.focus()
  await page.keyboard.press('Enter')
  await expect(partner).toBeFocused()
  await pick(page, partner, french ? 'Lecteur' : 'Reader')
  await pick(page, access.locator('select[name="internalAccess"]'), french ? 'Éditeur' : 'Editor')
  await noOverflow(page)
  await shot('choice')
  await save.focus()
  await page.keyboard.press('Enter')
  const notice = page.locator('.forge-notice[role="status"]')
  await expect(notice).toHaveText(french ? 'Accès mis à jour.' : 'Access updated.')
  await expect(page.locator('.forge-group-grants > li')).toHaveCount(4)

  // Hidden grants go only with the checkbox, in one collective removal.
  await summary.focus()
  await page.keyboard.press('Enter')
  const removal = access.locator('input[name="removeHidden"]')
  await expect(removal).not.toBeChecked()
  await contrast(access.locator('label', { has: page.locator('input[name="removeHidden"]') }))
  await removal.focus()
  await page.keyboard.press('Space')
  await expect(removal).toBeChecked()
  await save.focus()
  await page.keyboard.press('Enter')
  await expect(notice).toBeVisible()
  await expect(removal).toHaveCount(0)

  // A form left open elsewhere restores no value it did not change, and is refused once grants changed.
  const stale = await page.context().newPage()
  await stale.goto(guide)
  const staleNotice = stale.locator('.forge-notice[role="status"]')
  const submitStale = async () => {
    await stale.locator('.forge-detail__access summary').click()
    await stale.locator('.forge-detail__access button[value="access"]').click()
  }
  await summary.click()
  await pick(page, access.locator('select[name="internalAccess"]'), french ? 'Aucun' : 'None')
  await save.press('Enter')
  await expect(notice).toBeVisible()
  await submitStale()
  await expect(staleNotice).toHaveText(french ? 'Accès mis à jour.' : 'Access updated.')
  await expect(stale.locator('select[name="internalAccess"] option:checked')).toHaveText(
    french ? 'Aucun' : 'None',
  )
  await summary.click()
  await pick(
    page,
    access.locator('label', { hasText: 'Partner reviewers' }).locator('select'),
    french ? /^Retirer/ : /^Remove/,
  )
  await save.press('Enter')
  await expect(page.locator('.forge-group-grants > li')).toHaveCount(3)
  await submitStale()
  await expect(staleNotice).toContainText(
    french ? 'incompatible avec l’état actuel' : 'conflicts with the current state',
  )
  await stale.close()

  // Removing the actor's own last grant lands in the catalogue, which no longer lists the document.
  await summary.click()
  const own = access.locator('label', { hasText: 'Editorial team' }).locator('select')
  await pick(page, own, french ? /^Retirer/ : /^Remove/)
  await save.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/artefacts')
  await expect(notice).toHaveText(french ? 'Accès mis à jour.' : 'Access updated.')
  await expect(page.locator('.forge-content')).not.toContainText('Field guide')
  await noOverflow(page)
  await shot('after-own-removal')
})

test('a delegated reader finds a group to filter the catalogue with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const filters = page.locator('.forge-catalogue-filters')
  const find = filters.getByRole('button', { name: french ? 'Rechercher un groupe' : 'Find a group' })
  const choose = (label: string) =>
    page.getByRole('link', { name: `${french ? 'Filtrer' : 'Filter'} ${label}`, exact: true })
  const group = filters.locator('select[name="group"]')
  const guideRow = page.locator('[data-artefact-id]', { hasText: 'Field guide' })
  const search = async () => {
    if (!(await find.isVisible())) await filters.locator('summary').press('Enter')
    await focused(find, page)
    await noOverflow(page)
  }

  await page.goto(`${manage}/artefacts`)
  await expect(guideRow).toBeVisible()
  await page.locator('input[name="q"]').focus()
  await page.keyboard.type('field')
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === 'field')
  await search()
  await expect(group).toHaveCount(0)
  await shot('catalogue')
  await page.keyboard.press('Enter')

  // The search keeps the filters; an archived group is listed without a choice.
  await expect(page).toHaveURL((url) => url.pathname === '/groups' && url.searchParams.get('q') === 'field')
  await expect(choose('Editorial team')).toBeVisible()
  await noOverflow(page)
  await shot('groups')
  const next = page.locator('.forge-page-link[href*="cursor="], .forge-page-link a[href*="cursor="]')
  await focused(next, page)
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr', { hasText: 'Archived reviewers' })).toBeVisible()
  await expect(choose('Archived reviewers')).toHaveCount(0)
  await shot('groups-next')

  // A visible group may have no document to read.
  await focused(choose('Partner reviewers'), page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('group') === 'grp-1f20' && url.searchParams.get('q') === 'field',
  )
  await expect(filters.locator('summary')).toContainText('Partner reviewers')
  await expect(guideRow).toHaveCount(0)
  await search()
  await expect(group.locator('option:checked')).toHaveText('Partner reviewers')
  await shot('empty')

  await page.keyboard.press('Enter')
  const field = page.locator('.forge-content input[name="query"]')
  await field.focus()
  await page.keyboard.type('editorial')
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table tbody tr')).toHaveCount(1)
  await focused(choose('Editorial team'), page)
  await page.keyboard.press('Enter')
  await expect(guideRow).toBeVisible()
  await search()
  await expect(group.locator('option:checked')).toHaveText('Editorial team')
  await shot('filtered')

  await pick(page, group, french ? 'Tous les groupes' : 'All groups')
  await expect(page).toHaveURL(
    (url) => !url.searchParams.has('group') && url.searchParams.get('q') === 'field',
  )
  await expect(guideRow).toBeVisible()
  await expect(group).toHaveCount(0)

  // A refresh keeps an opaque reference exactly, even one that differs by a space.
  await page.goto(`${manage}/groups?for=catalogue&query=survey`)
  await focused(choose('Survey crew'), page)
  await page.keyboard.press('Enter')
  const notes = page.locator('[data-artefact-id]', { hasText: 'Survey notes' })
  await expect(notes).toBeVisible()
  await search()
  await pick(page, filters.locator('select[name="sort"]'), french ? 'Titre' : 'Title')
  await expect(page).toHaveURL((url) => url.searchParams.get('sort') === 'title')
  expect(new URL(page.url()).searchParams.get('group')).toBe('grp-7c41 ')
  await expect(group.locator('option:checked')).toHaveText('Survey crew')
  await expect(notes).toBeVisible()
  await expect(guideRow).toHaveCount(0)
})

test('a delegated Manager creates, copies and revokes a share link with the keyboard', async ({
  page,
  forge,
}, testInfo) => {
  await forge.demo('delegated')
  forge.mode('delegated')
  const french = testInfo.project.name === 'mobile'
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  const links = page.locator('.forge-panel-card', { has: page.locator('button[value="create-share"]') })
  const notice = page.locator('.forge-notice[role="status"]')
  const label = 'Dossier de presse des itinéraires littoraux et relevés de terrain'

  await page.goto(guide)
  await focused(links.locator('summary'), page)
  await page.keyboard.press('Enter')
  await expect(links.locator('input[name="key"]')).toHaveCount(0)
  await links.locator('input[name="label"]').focus()
  await page.keyboard.type(label)
  await page.keyboard.press('Enter')
  await expect(notice.locator('code')).toHaveText(/\/s\/field-guide\/[A-Za-z0-9_-]+\/$/)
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

  await focused(links.getByRole('link'), page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((address) =>
    address.pathname.startsWith('/artefacts/field-guide/share-links/'),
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
  await expect(notice).toContainText(french ? 'ont été révoqués' : 'share links revoked')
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
  await page.keyboard.type('/a/field-guide/')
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
