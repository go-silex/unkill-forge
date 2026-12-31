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
      audience: { internalAccess: 'reader' },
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
  await page.getByRole('link', { name: /^(All folders|Tous les dossiers)$/ }).click()
  await expect(page).toHaveURL(catalogue)
  await expect(cards).toHaveCount(3)
})

test('an administrator names a folder that has no document yet, then renames another', async ({
  page,
  forge,
}, testInfo) => {
  await library(forge)
  await page.goto(`${manage}/admin/folders`)
  const row = (tag: string) => page.locator('tr', { hasText: tag })
  await expect(row('client-acme')).toContainText(/No name yet|Pas encore de nom/)
  const added = page.locator('.forge-admin-panel form')
  await added.locator('[name="tag"]').fill('client-delta')
  await added.locator('[name="name"]').fill('Delta Works')
  await added.locator('button[type="submit"]').click()
  await expect(row('client-delta')).toContainText('Delta Works')
  await row('client-acme')
    .getByRole('button', { name: /^(Edit|Modifier)$/ })
    .click()
  const sheet = page.getByRole('dialog')
  await sheet.locator('[name="name"]').fill('Acme Holding')
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('folder-name-sheet.png') })
  await sheet.locator('button[type="submit"]').click()
  await expect(row('client-acme')).toContainText('Acme Holding')
  await noOverflow(page)
  await readyForCapture(page)
  await page.screenshot({ path: testInfo.outputPath('folder-names.png'), fullPage: true })
  await page.goto(catalogue)
  await expect(page.locator('.forge-folder__name')).toHaveText([
    'Acme Holding',
    'beta',
    'Delta Works',
    /^(Unfiled|Non classés)$/,
  ])
  await expect(page.locator('.forge-folder__count').nth(2)).toHaveText(/^(Empty|Vide)$/)
  await noOverflow(page)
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
