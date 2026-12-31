import { readFile } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { noOverflow } from './theme-checks'

const catalogue = `${manage}/artefacts`
const ready = (page: Page) =>
  expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
const shown = (page: Page) => page.frameLocator('.forge-room__frame').frameLocator('#forge-guest-artefact')

test('keys reach the deck without a click, and full screen shows it alone', async ({ page, forge }, info) => {
  await forge.publish('deck', await readFile('examples/decks/forgedeck.html', 'utf8'), 0)
  await page.goto(catalogue)
  await page.locator('.forge-catalogue-title').click()
  await ready(page)
  await expect(page.locator('#forge-room-panel-comments')).toBeHidden()
  const position = page.locator('#forge-room-position')
  await page.keyboard.press('ArrowRight')
  await expect(position).toContainText('2')

  // Opening the comments keeps the slide, the address and the way back.
  const comment = page.locator('#forge-room-comments')
  await comment.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${manage}/view/deck?panel=comments`)
  await expect(page.locator('#forge-room-panel-comments-title')).toBeFocused()
  await expect(comment).toHaveAttribute('aria-expanded', 'true')
  await expect(position).toContainText('2')
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('deck-comments.png') })
  await page.locator('#forge-room-panel-comments-close').click()
  await expect(page).toHaveURL(`${manage}/view/deck`)
  await expect(comment).toBeFocused()

  await page.locator('#forge-room-fullscreen').click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('forge-room-guest')
  await page.keyboard.press('ArrowLeft')
  await expect(position).toContainText('1')
  // Escape belongs to the browser window, which this harness does not have.
  await page.evaluate(() => document.exitFullscreen())
  await expect(page.locator('.forge-room__bar')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('deck.png') })

  await page.locator('#forge-room-present').click()
  await expect(page).toHaveURL(/mode=presenter/)
})

test('every button keeps an icon and its name on a phone', async ({ page, forge }, info) => {
  const french = info.project.name === 'mobile'
  await forge.publish('deck', await readFile('examples/decks/forgedeck.html', 'utf8'), 0)
  await page.goto(`${manage}/view/deck`)
  await ready(page)
  const bar = page.locator('.forge-room__bar')
  for (const name of french
    ? ['Accueil', 'Retour', 'Précédente', 'Suivante', 'Commenter', 'Partager', 'Détails', 'Plein écran']
    : ['Home', 'Back', 'Previous', 'Next', 'Comment', 'Share', 'Details', 'Full screen']) {
    const button = bar.getByRole(
      /screen|écran|Previous|Next|Précédente|Suivante/.test(name) ? 'button' : 'link',
      { name, exact: true },
    )
    await expect(button).toBeInViewport({ ratio: 1 })
    await expect(button.locator('svg, img')).toBeVisible()
  }
  await noOverflow(page)
})

for (const way of ['bar', 'browser'] as const)
  test(`back with the ${way} returns to the filters and the place, past the first page`, async ({
    page,
    forge,
  }) => {
    forge.mode('facets')
    await forge.demo('paginated')
    await page.goto(`${catalogue}?view=list&sort=title`)
    const url = page.url()
    const rows = page.locator('[data-artefact-id]')
    const first = await rows.count()
    await page.locator('.forge-page-link').scrollIntoViewIfNeeded()
    await expect.poll(() => rows.count()).toBeGreaterThan(first)
    const target = rows.last().locator('.forge-catalogue-title')
    await target.scrollIntoViewIfNeeded()
    const href = (await target.getAttribute('href')) ?? ''
    const scroll = await page.evaluate(() => scrollY)
    // Dispatched, because this check is about where the page was and a real click could scroll it.
    await target.dispatchEvent('click')
    await expect(page).toHaveURL(`${manage}${href}`)
    await expect(page.locator('.forge-room__bar')).toBeVisible()
    if (way === 'bar') await page.locator('#forge-room-back').click()
    else await page.goBack()
    await expect(page).toHaveURL(url)
    await expect(page.locator(`.forge-catalogue-title[href="${href}"]`)).toBeInViewport()
    expect(Math.abs((await page.evaluate(() => scrollY)) - scroll)).toBeLessThan(2)
  })

test('showing a comment outside the team changes the sentence and lasts for one comment', async ({
  page,
  forge,
}, info) => {
  await forge.seed()
  await page.goto(`${manage}/view/horizons-2027?panel=comments`)
  await ready(page)
  const composer = page.locator('.forge-comments__composer')
  const [team, outside] = [
    composer.locator('[data-readers="team"]'),
    composer.locator('[data-readers="outside"]'),
  ]
  await expect(team).toBeVisible()
  await expect(outside).toBeHidden()
  await composer.getByRole('checkbox').check()
  await expect(outside).toBeVisible()
  await expect(team).toBeHidden()
  await noOverflow(page)
  await composer.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('outside.png') })
  await composer.locator('textarea').fill('For the partners')
  await composer.locator('button[type="submit"]').click()
  await expect(page.locator('.forge-comments__threads')).toContainText('For the partners')
  await expect(composer.getByRole('checkbox')).not.toBeChecked()
  await expect(team).toBeVisible()
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('the bar links to the document and the panel opens and closes', async ({ page, forge }, info) => {
    await forge.publish('page', '<!doctype html><title>Page</title><h1>Plain page</h1>', 0)
    await page.goto(`${manage}/view/page`)
    // The first visit hands the session over to the read host, which takes a click without JavaScript.
    await page.getByRole('button').click()
    const panel = page.locator('#forge-room-panel-comments')
    await expect(panel).toBeHidden()
    await page.locator('#forge-room-comments').click()
    await expect(panel.getByText(/JavaScript/)).toBeVisible()
    await expect(panel.locator('form')).toBeHidden()
    await page.screenshot({ path: info.outputPath('no-js.png') })
    await page.locator('#forge-room-panel-comments-close').click()
    await expect(panel).toBeHidden()
    await page.locator('.forge-room__bar noscript a').click()
    await expect(page).toHaveURL(`${read}/a/page/`)
    await expect(page.getByRole('heading', { name: 'Plain page' })).toBeVisible()
  })
})

test('a page takes the keys too, but never from the person already typing', async ({ page, forge }) => {
  await forge.publish(
    'long',
    '<!doctype html><title>Long</title><style>body{height:4000px}</style><h1>Long page</h1>',
    0,
  )
  await page.goto(`${manage}/view/long`)
  await ready(page)
  await expect(shown(page).getByRole('heading')).toBeVisible()
  await expect(page.locator('.forge-room__frame')).toBeFocused()

  const guest = Promise.withResolvers<void>()
  await page.route('**/_forge/guest/**', async (route) => {
    await guest.promise
    await route.continue()
  })
  await page.goto(`${manage}/view/long?panel=comments`, { waitUntil: 'commit' })
  const text = page.locator('.forge-comments__composer textarea')
  await text.fill('A thought')
  guest.resolve()
  await ready(page)
  await expect(text).toBeFocused()
})
