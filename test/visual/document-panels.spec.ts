import { readFile } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'
import { focused, noOverflow } from './theme-checks'

const deck = () => readFile('examples/decks/forgedeck.html', 'utf8')

test('the Share and Details panels work with the keyboard and keep the slide and the draft', async ({
  page,
  forge,
}, info) => {
  await forge.publish('deck', await deck(), 0)
  await page.goto(`${manage}/view/deck`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  const position = page.locator('#forge-room-position')
  await page.keyboard.press('ArrowRight')
  await expect(position).toContainText('2')
  const panel = (name: string) => page.locator(`#forge-room-panel-${name}`)
  const open = async (name: string) => {
    await page.locator(`#forge-room-${name}`).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(`${manage}/view/deck?panel=${name}`)
    await expect(panel(name)).toBeVisible()
    await expect(page.locator('.forge-room__panel:visible')).toHaveCount(1)
    await noOverflow(page)
  }
  await open('comments')
  const draft = panel('comments').locator('.forge-comments__composer textarea')
  await draft.fill('A thought')
  await open('share')
  await page.screenshot({ path: info.outputPath('share.png') })
  await open('details')
  await page.screenshot({ path: info.outputPath('details.png') })
  await open('comments')
  await expect(draft).toHaveValue('A thought')
  await expect(position).toContainText('2')

  // A change returns to the panel, which says so.
  await open('share')
  const create = panel('share').locator('details', { has: page.locator('button[value="create-share"]') })
  await focused(create.locator('summary'), page)
  await page.keyboard.press('Enter')
  await create.locator('input[name="label"]').focus()
  await page.keyboard.type('Press')
  await page.keyboard.press('Enter')
  await expect(panel('share').locator('.forge-notice code')).toContainText(`${read}/s/deck/`)
  await expect(page).toHaveURL(/\/view\/deck\?panel=share/)
  await noOverflow(page)
  await panel('share').locator('.forge-share-links').scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('share-link.png'), mask: [page.locator('.forge-copy code')] })
  const recipient = page.waitForEvent('popup')
  await panel('share').locator('.forge-share-links a[target="_blank"]').press('Enter')
  await expect(await recipient).toHaveURL(new RegExp(`^${read}/s/deck/`))
  await (await recipient).close()

  await open('details')
  await focused(panel('details').locator('summary').last(), page)
  await page.keyboard.press('Enter')
  await expect(panel('details').locator('input[name="tags"]')).toBeVisible()
  await noOverflow(page)
  await panel('details').locator('input[name="tags"]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('settings.png') })
})

test('a delegated change is reviewed and saved inside the Share panel', async ({ page, forge }, info) => {
  await forge.demo('delegated-sharing')
  forge.mode('delegated')
  await page.goto(`${manage}/view/river-atlas?panel=share`)
  const panel = page.locator('#forge-room-panel-share')
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('delegated.png') })
  await panel.locator('.forge-detail__access summary').click()
  await panel.locator('.forge-detail__access button[value="review-groups"]').click()
  await expect(panel.locator('select[name="grant"]').first()).toBeVisible()
  await panel.locator('input[name="shareLink"]').check()
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('editor.png') })
  await panel.locator('button[value="review-access"]').click()
  await expect(panel.locator('.forge-table')).toBeVisible()
  await expect(page.locator('.forge-room__frame')).toBeVisible()
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('review.png') })
  await panel.locator('button[value="access"]').click()
  await expect(page).toHaveURL(/\/view\/river-atlas\?panel=share/)
  await expect(panel.locator('.forge-notice[role="status"]').first()).toBeVisible()
})

test('the former address keeps its anchor, and a document that cannot show still has its details', async ({
  page,
  forge,
}, info) => {
  await forge.publish('page', '<!doctype html><title>Page</title><h1>Plain page</h1>', 0)
  await page.goto(`${manage}/artefacts/page#access`)
  await expect(page).toHaveURL(`${manage}/view/page?panel=share`)
  await expect(page.locator('#forge-room-panel-share')).toBeVisible()
  await expect(page.locator('.forge-room__panel:visible')).toHaveCount(1)
  // The browser downloads this entry rather than showing it.
  await forge.tool('publish', {
    slug: 'archive',
    mode: 'replace',
    expectedRevision: 0,
    audience: { internalAccess: 'reader' },
    files: [{ path: 'survey.zip', content: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', encoding: 'base64' }],
  })
  await page.goto(`${manage}/view/archive`)
  await page.locator('#forge-room-details').click()
  await expect(page.locator('#forge-room-panel-details .forge-detail__current')).toBeVisible()
  await expect(page.locator('#forge-room-panel-details')).toContainText('survey.zip')
  await page.screenshot({ path: info.outputPath('unavailable.png') })
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('panels open from the address and the bar, and a change returns to its panel', async ({
    page,
    forge,
  }, info) => {
    await forge.publish('page', '<!doctype html><title>Page</title><h1>Plain page</h1>', 0)
    await page.goto(`${manage}/view/page?panel=share`)
    // The first visit hands the session over to the read host, which takes a click without JavaScript.
    await page.getByRole('button').click()
    const share = page.locator('#forge-room-panel-share')
    await expect(share).toBeVisible()
    await share.locator('details:has(button[value="create-share"]) > summary').click()
    await share.locator('button[value="create-share"]').click()
    await expect(share.locator('.forge-share-links > li')).toHaveCount(1)
    await page.screenshot({ path: info.outputPath('no-js-share.png') })
    await page.locator('#forge-room-details').click()
    await expect(page.locator('#forge-room-panel-details')).toBeVisible()
    await expect(share).toBeHidden()
    await expect(page.frameLocator('.forge-room__frame').locator('body')).toBeAttached()
  })
})
