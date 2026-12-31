import { readFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { longTitle, type Theme } from './protocol'
import { capture, contrast, focused, noOverflow, wrapped } from './theme-checks'

const themes: Theme[] = ['atlas', 'press', 'relay']
const catalogue = `${manage}/artefacts`
const detail = `${catalogue}/horizons-2027`
const room = `${manage}/view/horizons-2027`
const gallery = `${read}/?public=1`
const artefact = `${read}/a/horizons-2027/`

async function appearance(page: Page) {
  return page
    .locator('.forge-title')
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.color, style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight]
    })
}

async function artefactPresentation(page: Page) {
  const heading = page
    .frameLocator('.forge-room__frame')
    .frameLocator('#forge-guest-artefact')
    .getByRole('heading', { name: 'Une année sur le terrain' })
  await expect(heading).toBeVisible()
  return heading.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      html: element.ownerDocument.documentElement.outerHTML,
      font: style.font,
      color: style.color,
      background: getComputedStyle(element.ownerDocument.body).backgroundColor,
    }
  })
}

async function bodyAppearance(page: Page) {
  return page.locator('body').evaluate((element) => {
    const style = getComputedStyle(element)
    return [style.color, style.backgroundColor, style.fontFamily]
  })
}

async function publicDocument(page: Page) {
  const response = await page.goto(artefact)
  expect(response?.status()).toBe(200)
  const html = await response?.text()
  await expect(page.getByRole('heading', { name: 'Une année sur le terrain' })).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(Array.from(document.images, (image) => image.decode()))
  })
  return { html, image: await page.screenshot({ animations: 'disabled' }) }
}

for (const theme of themes) {
  test(`${theme} reference theme across Forge surfaces`, async ({ page, forge }, testInfo) => {
    test.setTimeout(120_000)
    const mobile = testInfo.project.name === 'mobile'
    await forge.seed({ longTitle: true })
    const original = await publicDocument(page)
    await page.goto(room)
    await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
    const nativeDocument = await artefactPresentation(page)
    await page.goto(catalogue)
    const nativeAppearance = await appearance(page)
    const nativeBody = await bodyAppearance(page)

    forge.mode(theme)
    const css = await page.goto(`${manage}/_theme/theme.css`)
    expect(css?.status()).toBe(200)
    expect(css?.headers()['content-type']).toContain('text/css')
    expect(await css?.text()).toBe(readFileSync(`examples/themes/${theme}/theme.css`, 'utf8'))

    await page.goto(catalogue)
    await expect(page.locator('html')).toHaveAttribute('lang', mobile ? 'fr' : 'en')
    expect(await bodyAppearance(page)).not.toEqual(nativeBody)
    const titleLink = page.getByRole('link', { name: longTitle, exact: true })
    await focused(titleLink, page)
    await wrapped(titleLink.locator('span'))
    await contrast(titleLink.locator('span'))
    if (mobile) await expect(page.locator('.forge-catalogue-filters')).not.toHaveAttribute('open', '')
    await capture(page, theme, testInfo.project.name, 'catalogue')

    await page.goto(catalogue)
    const filters = page.locator('.forge-catalogue-filters')
    if (mobile) {
      await expect(filters).not.toHaveAttribute('open', '')
      await filters.locator('summary').click()
    }
    await expect(filters).toHaveAttribute('open', '')
    const tagFilter = filters.locator('.forge-tag-filter[name="tag"]')
    await expect(tagFilter).toBeVisible()
    await focused(tagFilter, page)
    await expect(tagFilter).toBeInViewport({ ratio: 1 })
    await capture(page, theme, testInfo.project.name, 'catalogue-filter')

    await page.goto(detail)
    const detailTitle = page.getByRole('heading', { name: longTitle, exact: true })
    await wrapped(detailTitle)
    await contrast(detailTitle.locator('span').last())
    await focused(page.locator('.forge-detail__actions a').first(), page)
    await capture(page, theme, testInfo.project.name, 'detail')

    await page.goto(room)
    await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
    const roomTitle = page.getByRole('heading', { name: longTitle, exact: true })
    await wrapped(roomTitle)
    await contrast(roomTitle.locator('span').last())
    await focused(page.locator('.forge-content a:visible, .forge-content button:visible').first(), page)
    expect(await artefactPresentation(page)).toEqual(nativeDocument)
    await capture(page, theme, testInfo.project.name, 'room')

    await page.goto(gallery)
    const card = page.getByRole('link', { name: longTitle })
    const galleryTitle = card.locator('.forge-gallery__title')
    await expect(galleryTitle).toHaveText(longTitle)
    await wrapped(galleryTitle)
    await contrast(galleryTitle)
    await focused(card, page)
    await capture(page, theme, testInfo.project.name, 'gallery')

    await page.goto(gallery)
    const publicTagFilter = page.locator('.forge-tag-filter[name="tag"]')
    await expect(publicTagFilter).toBeVisible()
    await focused(publicTagFilter, page)
    await expect(publicTagFilter).toBeInViewport({ ratio: 1 })
    await capture(page, theme, testInfo.project.name, 'gallery-filter')

    const themed = await publicDocument(page)
    expect(themed.html).toBe(original.html)
    expect(themed.image).toEqual(original.image)
    await noOverflow(page)

    forge.mode('default')
    await page.goto(catalogue)
    expect(await appearance(page)).toEqual(nativeAppearance)
    expect(await bodyAppearance(page)).toEqual(nativeBody)
    const restored = await publicDocument(page)
    expect(restored.html).toBe(original.html)
    expect(restored.image).toEqual(original.image)
  })
}
