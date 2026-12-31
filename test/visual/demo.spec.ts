import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { readyForCapture } from './theme-checks'

const examples = process.env.FORGE_EXAMPLES === '1'
const interactive = !examples && process.env.FORGE_DEMO_INTERACTIVE === '1'
const selected = process.env.FORGE_DEMO
const titles = ['After dusk: a shore walk', 'Tide log: seven mornings', 'A field guide to rock pools']
const gallery = `${read}/?public=1`
const catalogue = `${manage}/artefacts`

async function capture(page: Page, project: string, name: string) {
  // Clicking the page background clears focus from the control used to reach this state.
  await page.mouse.click(0, 0)
  await page.keyboard.press('Control+Home')
  await readyForCapture(page)
  await page.screenshot({
    path: `test-results/story/${project}/${name}.png`,
    fullPage: true,
    animations: 'disabled',
  })
}

const modes = examples ? ['catalogue', 'gallery', 'empty'] : [selected]
for (const mode of modes) {
  test(
    examples ? `explore a disposable local Forge · ${mode}` : 'explore a disposable local Forge',
    async ({ page, forge }, info) => {
      forge.mode(mode === 'gallery' ? 'default' : 'off')
      if (mode === 'empty') await forge.firstUse('publisher')
      else await forge.demo('demo')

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
          if (mode === 'gallery') await capture(page, info.project.name, 'catalogue')
          await page.goto(gallery)
          const cards = page.locator('.forge-gallery__card')
          if (mode === 'gallery') {
            await expect(cards.locator('.forge-gallery__title')).toHaveText(titles)
            await expect(cards.locator('img')).toHaveCount(3)
            await expect(page.locator('body')).not.toContainText('Station handover')
            await expect(page.locator('.forge-tag-filter')).not.toContainText('crew')
            await page.locator('.forge-tag-filter').selectOption('report')
            await page.locator('.forge-public-search button').click()
            await expect(cards.locator('.forge-gallery__title')).toHaveText([titles[1]])
            await cards.first().click()
            await expect(page).toHaveURL(`${read}/a/tide-log/`)
            await expect(page).toHaveTitle(titles[1])
            await expect(page.locator('h1')).toBeVisible()
            await page.goBack()
            await expect(cards.locator('.forge-gallery__title')).toHaveText([titles[1]])
            await page.goto(gallery)
            await cards.first().click()
            await expect(page).toHaveURL(`${read}/a/after-dusk/`)
            await expect(page.locator('[data-forge-slide]').first()).toBeVisible()
          } else {
            await expect(page.locator('.forge-panel--gallery')).toHaveCount(0)
            await expect(page.locator('body')).not.toContainText(titles[0])
          }
          await page.goto(catalogue)
          await page.locator('.forge-catalogue-title').first().click()
          await expect(page).toHaveURL(`${manage}/view/after-dusk`)
          await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
          await expect(
            page
              .frameLocator('.forge-room__frame')
              .frameLocator('#forge-guest-artefact')
              .locator('[data-forge-slide]')
              .first(),
          ).toBeVisible()
          await page.goBack()
          await expect(page.locator('.forge-catalogue-title')).toHaveText([...titles, 'Station handover'])
          await page.locator('.forge-catalogue-action a').first().click()
          await expect(page.locator('.forge-detail__current')).toContainText('2')
          if (mode === 'gallery') {
            const revisions = page.locator('.forge-detail__disclosure').first()
            await revisions.locator('summary').click()
            await expect(revisions).toHaveAttribute('open', '')
            await expect(revisions.locator('.forge-version')).toContainText('1')
            await expect(revisions.locator('.forge-version')).toBeVisible()
            await capture(page, info.project.name, 'detail')
          }
          await page.locator('.forge-detail__actions a').first().click()
          await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
          await page.locator('#forge-room-comment').click()
          await expect(page.locator('.forge-comments__threads')).toContainText(
            'Keep the last stop in the walk. It gives the group time to compare notes.',
          )
          await expect(
            page.getByText('Keep the last stop in the walk. It gives the group time to compare notes.'),
          ).toBeVisible()
          const slides = page.frameLocator('.forge-room__frame').frameLocator('#forge-guest-artefact')
          await expect(slides.locator('[data-forge-slide]').first()).toBeVisible()
          if (mode === 'gallery') await capture(page, info.project.name, 'room')
        }
      }
      if (interactive) {
        console.log(`Local demo: ${catalogue}${mode === 'gallery' ? ` · Public gallery: ${gallery}` : ''}`)
        console.log('Use this Chromium window only. Close the original tab to stop and discard the demo.')
        await page.waitForEvent('close')
      }
    },
  )
}
