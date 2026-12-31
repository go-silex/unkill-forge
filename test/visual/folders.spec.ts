import { readFile } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow, readyForCapture } from './theme-checks'

const catalogue = `${manage}/artefacts`

type Forge = { mode(mode: 'folders'): void; demo(sample: 'facets'): Promise<void> } & {
  tool(name: string, args: object): Promise<unknown>
}

async function library(forge: Forge) {
  forge.mode('folders')
  await forge.demo('facets')
  const cover = await readFile(new URL('./horizons.jpg', import.meta.url), 'base64')
  for (const [slug, title, tags] of [
    ['acme-plan', 'Acme plan', ['client-acme', 'type-report']],
    ['loose-notes', 'Loose notes', ['type-brief']],
  ] as const)
    await forge.tool('publish', {
      slug,
      title,
      tags,
      mode: 'replace',
      expectedRevision: 0,
      audience: { internalAccess: 'reader', groups: [{ group: 'review-team', access: 'reader' }] },
      files: [
        { path: 'index.html', content: `<!doctype html><h1>${title}</h1>` },
        ...(slug === 'acme-plan' ? [{ path: 'og.jpg', content: cover, encoding: 'base64' }] : []),
      ],
    })
}

// On a phone, the sidebar is the menu.
async function sidebar(page: Page, mobile: boolean) {
  if (mobile) await page.locator('summary.forge-menu').click()
  return page.locator(mobile ? '.forge-drawer .forge-nav' : '.forge-tray__sections .forge-nav')
}

test('the home page opens on folders, and a folder keeps its place while filters change', async ({
  page,
  forge,
}, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  await library(forge)
  await page.goto(`${catalogue}?view=grid`)
  const cards = page.locator('.forge-folder')
  await expect(cards.locator('.forge-folder__name')).toHaveText(['acme', 'beta', /^(Unfiled|Non classés)$/])
  await expect(cards.locator('.forge-folder__count')).toHaveText(['3 documents', '1 document', '1 document'])
  const cover = cards.first().locator('img')
  await cover.scrollIntoViewIfNeeded()
  await expect.poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('folders-home.png'), fullPage: true })

  // Searching from the home page lists documents only.
  const search = page.locator('.forge-catalogue-controls input[name="q"]')
  await search.fill('beta')
  await expect(cards).toHaveCount(0)
  await expect(page.locator('.forge-gallery__title')).toHaveText(['Beta brief'])
  await search.fill('')
  await expect(cards).toHaveCount(3)

  await cards.first().focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${catalogue}?facet=client-acme`)
  await expect(page.locator('.forge-title')).toHaveText('acme')
  const titles = page.locator('.forge-gallery__title, .forge-catalogue-title')
  await expect(titles).toHaveText(['Acme plan', 'Acme report', 'Acme brief'])
  if (mobile) await page.locator('.forge-catalogue-filters > summary').click()
  const type = page.locator('select[name="facet"]')
  await expect(type).toHaveCount(1)
  await type.selectOption('type-report')
  await expect(titles).toHaveText(['Acme plan', 'Acme report'])
  await expect
    .poll(() => new URL(page.url()).searchParams.getAll('facet').sort())
    .toEqual(['client-acme', 'type-report'])
  await expect(page.locator('.forge-title')).toHaveText('acme')
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('folder.png'), fullPage: true })

  const nav = await sidebar(page, mobile)
  await expect(nav.locator('[aria-current="page"]')).toHaveText('acme')
  if (mobile) await page.screenshot({ path: testInfo.outputPath('folder-menu.png') })
  await nav.getByRole('link', { name: /^(Unfiled|Non classés)$/ }).click()
  await expect(titles).toHaveText(['Loose notes'])
  const back = page.getByRole('link', { name: /^(All folders|Tous les dossiers)$/ })
  await back.click()
  await expect(page).toHaveURL(catalogue)
  await expect(cards).toHaveCount(3)

  // Both lists have the same menus, so the status changes in place, and the way back follows it.
  await page.goto(`${manage}/view/loose-notes?panel=details`)
  const archive = page.getByRole('button', { name: /^Archive[r]?$/ })
  const settings = page.locator('#forge-room-panel-details details', { has: page.locator('[name="tags"]') })
  await settings.locator('summary').first().click()
  await settings.locator(archive).click()
  await page.locator('.forge-sheet:visible').locator(archive).click()
  await expect(page.locator('.forge-notice button[value="unarchive"]')).toBeVisible()
  await page.goto(`${catalogue}?unfiled=1`)
  await expect(titles).toHaveCount(0)
  await search.evaluate((input) => input.setAttribute('data-same-page', ''))
  if (mobile) await page.locator('.forge-catalogue-filters > summary').click()
  await page.locator('select[name="archived"]').selectOption('1')
  await expect(titles).toHaveText(['Loose notes'])
  await expect(search).toHaveAttribute('data-same-page')
  await back.click()
  await expect(page).toHaveURL(`${catalogue}?archived=1`)
  await expect(cards.locator('.forge-folder__name')).toHaveText([/^(Unfiled|Non classés)$/])
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('a folder opens and Apply stays inside it', async ({ page, forge }) => {
    await library(forge)
    await page.goto(`${catalogue}?view=list`)
    await page.locator('.forge-folder').first().click()
    const controls = page.locator('.forge-catalogue-controls')
    await controls.locator('input[name="q"]').fill('brief')
    await controls.getByRole('button', { name: /^(Apply|Appliquer)$/ }).click()
    await expect(page.locator('.forge-catalogue-title')).toHaveText(['Acme brief'])
    expect(new URL(page.url()).searchParams.get('facet')).toBe('client-acme')
  })
})
