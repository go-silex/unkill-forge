import { expect } from '@playwright/test'
import { manage, read, test } from './fixture'

const interactive = process.env.FORGE_DEMO_INTERACTIVE === '1'
const mode = process.env.FORGE_DEMO
const titles = ['After dusk: a shore walk', 'Tide log: seven mornings', 'A field guide to rock pools']
const gallery = `${read}/?public=1`
const catalogue = `${manage}/artefacts`

test('explore a disposable local Forge', async ({ page, context, forge }) => {
  await context.route(
    (url) => url.origin !== manage && url.origin !== read,
    (route) => route.abort(),
  )
  forge.mode(mode === 'gallery' ? 'default' : 'off')
  if (mode === 'empty') await forge.firstUse('publisher')
  else await forge.demo()

  await page.goto(catalogue)
  if (mode === 'empty') {
    const connect = page.locator('[data-catalogue-results] a[href="/connect"]')
    await expect(connect).toBeVisible()
    if (!interactive) {
      await connect.click()
      await expect(page).toHaveURL(`${manage}/connect`)
      await forge.confirmFirstPublish()
      await page.goto(catalogue)
      await expect(page.locator('.forge-catalogue-title')).toHaveText(['hello'])
    }
  } else {
    await expect(page.locator('.forge-catalogue-title')).toHaveText([...titles, 'Station handover'])
    if (!interactive) {
      await page.goto(gallery)
      const cards = page.locator('.forge-gallery__card')
      if (mode === 'gallery') {
        await expect(cards.locator('.forge-gallery__title')).toHaveText(titles)
        await expect(cards.locator('img')).toHaveCount(3)
        await expect(page.locator('body')).not.toContainText('Station handover')
        await expect(page.locator('.forge-tag-filter')).not.toContainText('crew')
        await cards.first().click()
        await expect(page).toHaveURL(`${read}/a/after-dusk/`)
        await expect(page.locator('[data-forge-slide]').first()).toBeVisible()
      } else {
        await expect(page.locator('.forge-panel--gallery')).toHaveCount(0)
        await expect(page.locator('body')).not.toContainText(titles[0])
      }
      await page.goto(catalogue)
      await page.locator('.forge-catalogue-title').first().click()
      await expect(page.locator('.forge-detail__current')).toContainText('2')
      await page.locator('.forge-detail__actions a').first().click()
      await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
      await expect(page.locator('.forge-comments__threads')).toContainText('Keep the last stop')
      const slides = page.frameLocator('.forge-room__frame').frameLocator('#forge-guest-artefact')
      await expect(slides.locator('[data-forge-slide]').first()).toBeVisible()
    }
  }
  if (interactive) {
    console.log(`Local demo: ${catalogue}${mode === 'gallery' ? ` · Public gallery: ${gallery}` : ''}`)
    console.log('Use this Chromium window only. Close the original tab to stop and discard the demo.')
    await page.waitForEvent('close')
  }
})
