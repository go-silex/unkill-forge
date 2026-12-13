import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { showcaseThemes } from './protocol'
import { noOverflow, readyForCapture } from './theme-checks'

const selected = process.env.FORGE_SHOWCASE_THEME
const interactive = process.env.FORGE_DEMO_INTERACTIVE === '1'
const gallery = `${read}/`
const items = [
  { title: 'After dusk: a shore walk', slug: 'after-dusk' },
  { title: 'Tide log: seven mornings', slug: 'tide-log' },
  { title: 'A field guide to rock pools', slug: 'field-kit' },
]

async function publicOnly(page: Page) {
  expect(await page.content()).not.toMatch(
    /station-handover|Station handover|\bcrew\b|Keep the last stop|owner@example.test/i,
  )
  await noOverflow(page)
}

async function inventory(page: Page) {
  const cards = page.locator('.forge-gallery__card')
  await expect(cards.locator('.forge-gallery__title')).toHaveText(items.map(({ title }) => title))
  await expect(page.locator('.forge-tag-filter option:not([value=""])')).toHaveText([
    'guide',
    'report',
    'slides',
  ])
  for (const [i, { slug }] of items.entries()) {
    const image = cards.nth(i).locator('img')
    await expect(image).toHaveAttribute('src', `/_forge/preview/${slug}`)
    await image.scrollIntoViewIfNeeded()
    await image.evaluate((img: HTMLImageElement) => img.decode())
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await publicOnly(page)
}

for (const theme of showcaseThemes) {
  if (selected && theme !== selected) continue
  test(`anonymous gallery · ${theme}`, async ({ page, forge }, info) => {
    forge.mode(theme === 'editions' ? 'default' : theme)
    await forge.demo('showcase')
    await page.goto(gallery)
    const cards = page.locator('.forge-gallery__card')
    await expect(cards).toHaveCount(3)
    if (interactive) {
      console.log(
        `Local showcase: ${gallery} · ${theme}. Close the original tab to stop and discard the demo.`,
      )
      await page.waitForEvent('close')
      return
    }

    const capture = async (name: string) => {
      await readyForCapture(page)
      await page.screenshot({
        path: `test-results/showcase/${theme}/${info.project.name}/${name}.png`,
        fullPage: true,
      })
    }
    await inventory(page)
    await capture('grid')
    const views = page.locator('.forge-views a')
    await views.last().click()
    await expect(page.locator('.forge-gallery--list')).toBeVisible()
    await inventory(page)
    await capture('list')
    const search = page.locator('#public-query')
    const submit = page.locator('.forge-public-search button')
    await search.fill('seven mornings')
    await submit.click()
    await expect(cards.locator('.forge-gallery__title')).toHaveText([items[1].title])
    await search.fill('')
    await page.locator('.forge-tag-filter').selectOption('guide')
    await submit.click()
    await expect(cards.locator('.forge-gallery__title')).toHaveText([items[2].title])
    await search.fill('dusk')
    await submit.click()
    await expect(cards).toHaveCount(0)
    await expect(page.locator('.forge-empty')).toBeVisible()
    await publicOnly(page)
    await capture('empty')
    await page.locator('.forge-empty a').click()
    await expect(page.locator('.forge-gallery--list .forge-gallery__card')).toHaveCount(3)
    await views.first().click()
    await expect(page.locator('.forge-gallery--list')).toHaveCount(0)

    for (const { slug, title } of items) {
      await cards.filter({ hasText: title }).click()
      await expect(page).toHaveURL(`${read}/a/${slug}/`)
      await expect(page).toHaveTitle(title)
      await expect(page.locator('h1')).toBeVisible()
      await publicOnly(page)
      if (slug === 'after-dusk') {
        await page.locator('a[href="#light"]').first().click()
        await expect(page.locator('#light')).toBeInViewport()
      }
      await page.goto(gallery)
    }
    await page.locator(`header a[href="${manage}/artefacts"]`).click()
    await expect(page).toHaveURL((url) => url.origin === manage && url.pathname === '/login')
    await publicOnly(page)
  })
}
