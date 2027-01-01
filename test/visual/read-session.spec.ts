import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'

const room = (slug: string) => `${manage}/view/${slug}`
const button = (page: Page) => page.locator('.forge-panel--handoff button')
const label = /Continue to Forge|Continuer vers Forge/

// Every page Chromium shows at the top level, redirects excluded.
function pages(page: Page) {
  const shown: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) shown.push(new URL(frame.url()).pathname)
  })
  return shown
}

test('the first document passes through the read host, the next ones open directly', async ({
  page,
  forge,
}) => {
  await forge.publish('first', '<h1>First</h1>', 0)
  await forge.publish('second', '<h1>Second</h1>', 0)
  const entry = (name: string) =>
    page
      .frameLocator('.forge-room__frame')
      .frameLocator('#forge-guest-artefact')
      .getByRole('heading', { name })
  await page.goto(room('first'))
  await expect(entry('First')).toBeVisible()
  await expect(page).toHaveURL(room('first'))

  const shown = pages(page)
  await page.goto(room('second'))
  await expect(entry('Second')).toBeVisible()
  await expect(page).toHaveURL(room('second'))
  expect(new Set(shown)).toEqual(new Set(['/view/second']))
  await page.reload()
  await expect(entry('Second')).toBeVisible()
  expect(new Set(shown)).toEqual(new Set(['/view/second']))
})

test('the handoff shows only its background, then a button if it is still there', async ({
  page,
  forge,
}, info) => {
  await forge.publish('first', '<h1>First</h1>', 0)
  // Block the automatic submission, and hold the two-second delay where it is, so that the machine's speed
  // does not decide this test.
  await page.addInitScript(() => {
    HTMLFormElement.prototype.submit = () => {}
    addEventListener('DOMContentLoaded', () => {
      for (const animation of document.getAnimations()) animation.pause()
    })
  })
  await page.goto(room('first'))
  await expect(page).toHaveURL(/\/auth\/handoff/)
  await expect(button(page)).toBeHidden()
  await expect(page.locator('.forge-brand')).toBeHidden()
  await expect(page.getByRole('button')).toHaveCount(0)
  const delays = await page.evaluate(() =>
    document.getAnimations().map((animation) => animation.effect?.getTiming().delay),
  )
  expect(delays).toEqual([2000, 2000])
  await page.screenshot({ path: info.outputPath('handoff-before.png') })

  await page.evaluate(() => {
    for (const animation of document.getAnimations()) animation.play()
  })
  await expect(button(page)).toBeVisible()
  await expect(page.locator('[aria-live="polite"]').getByRole('button', { name: label })).toBeVisible()
  await page.screenshot({ path: info.outputPath('handoff-after.png') })

  await page.keyboard.press('Tab')
  for (let presses = 0; presses < 3; presses++) {
    if (await button(page).evaluate((element) => element === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(button(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(room('first'))
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('the handoff shows its button at once, and the button continues', async ({ page, forge }) => {
    await forge.publish('first', '<h1>First</h1>', 0)
    await page.goto(room('first'))
    await expect(button(page)).toBeVisible({ timeout: 1000 })
    await button(page).click()
    await expect(page).toHaveURL(`${room('first')}?_forge_room=1`)
  })
})
