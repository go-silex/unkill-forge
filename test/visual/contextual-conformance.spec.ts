import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow, pick } from './theme-checks'

// One person in Chromium and their agent through MCP, on one installation of contract version 2: what one
// changes the other reads, and one withdrawal reaches both. English on desktop, French on a narrow screen.
test('a browser and an agent share one authority, one document and one audit', async ({
  page,
  forge,
}, testInfo) => {
  const french = testInfo.project.name === 'mobile'
  if (french) await page.setExtraHTTPHeaders({ 'accept-language': 'fr' })
  const shot = async (name: string) => {
    await noOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
    })
  }
  type Told = {
    value: { access?: string; error?: string; reason?: string; audience?: Record<string, unknown> }
    decisions: [operation: string, outcome: string, context: string | null][]
  }
  const slug = 'river-atlas'
  const tool = async (name: string, args = {}) => (await forge.tool(name, { slug, ...args })) as Told
  const document = `${manage}/artefacts/${slug}`
  const unit = 'ctx-unit-a'

  // The person closes the internal access with the keyboard; their agent reads the result.
  await forge.demo('contextual-sharing')
  forge.mode('contextual')
  expect((await tool('get_artefact')).value).toMatchObject({
    access: 'manager',
    audience: { internalAccess: 'editor' },
  })
  await page.goto(document)
  const access = page.locator('.forge-detail__access')
  await focused(access.locator('summary'), page)
  await page.keyboard.press('Enter')
  await pick(page, access.locator('select[name="internalAccess"]'), french ? /^Aucun/ : /^None/)
  await shot('before')
  await access.locator('button[value="review-access"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-table')).toContainText(french ? '→ Aucun' : '→ None')
  await shot('review')
  await page.locator('button[value="access"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-notice[role="status"]').first()).toBeVisible()
  await shot('saved')
  const read = await tool('get_artefact')
  expect(read.value.audience).toMatchObject({ internalAccess: 'none' })
  expect(read.decisions).toContainEqual(['manage.artefact_action', 'allowed', unit])

  // The agent opens it to the public; the person's next page shows it.
  const opened = await tool('set_visibility', { visibility: 'public' })
  expect(opened.decisions.at(-1)).toEqual(['mcp.set_visibility', 'allowed', unit])
  await page.reload()
  await expect(page.locator('main')).toContainText('Public')
  await shot('public')
  expect((await tool('set_visibility', { visibility: 'private' })).value.error).toBeUndefined()

  // Without its power, neither opens it again.
  await forge.demo('contextual-reduced')
  const refused = await tool('set_visibility', { visibility: 'public' })
  expect(refused.value).toMatchObject({ error: 'forbidden', reason: 'power_missing' })
  expect(refused.decisions.at(-1)).toEqual(['mcp.set_visibility', 'denied', unit])
  await page.goto(document)
  await page.locator('.forge-detail__access summary').click()
  await expect(page.locator('.forge-detail__access option[value="public"]')).toBeDisabled()
  await shot('reduced')

  // Detached from the unit, neither reaches it; an outage is told as an outage to both.
  await forge.demo('contextual-detached')
  expect((await tool('get_artefact')).value.error).toBe('not_found')
  expect((await page.goto(document))?.status()).toBe(404)
  await shot('detached')
  await forge.demo('contextual-outage')
  expect((await tool('get_artefact')).value.error).toBe('unavailable')
  expect((await page.goto(document))?.status()).toBe(503)
  await shot('outage')

  await forge.demo('contextual-sharing')
  expect((await tool('get_artefact')).value.access).toBe('manager')
  expect((await page.goto(document))?.status()).toBe(200)
})
