import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow, pick } from './theme-checks'

// One signed-in person in Chromium, their consented connection and their API token, on one installation of
// contract version 2: what one changes the others read, and one withdrawal reaches them all. English on desktop, French on a narrow screen.
test('a browser, a connection and a token share one authority, one document and one audit', async ({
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
    decisions: [operation: string, outcome: string, context: string | null, kind: string][]
  }
  const slug = 'river-atlas'
  const tool = async (name: string, args = {}, agent: 'token' | 'connection' = 'token') =>
    (await forge.tool(name, { slug, ...args }, agent)) as Told
  // Both agents read the document; what they learn of its access must agree.
  const read = async () => {
    const [byToken, byConnection] = [await tool('get_artefact'), await tool('get_artefact', {}, 'connection')]
    const learned = ({ value }: Told) => [value.access, value.error, value.audience?.internalAccess]
    expect(learned(byConnection)).toEqual(learned(byToken))
    return byConnection
  }
  const document = `${manage}/artefacts/${slug}`
  const unit = 'ctx-unit-a'

  // The person closes the internal access with the keyboard; their agents read the result.
  await forge.demo('contextual-sharing')
  forge.mode('contextual')
  expect((await read()).value).toMatchObject({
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
  const closed = await read()
  expect(closed.value.audience).toMatchObject({ internalAccess: 'none' })
  expect(closed.decisions).toContainEqual(['manage.artefact_action', 'allowed', unit, 'human'])

  // The agent opens it to the public; the person's next page shows it.
  const opened = await tool('set_visibility', { visibility: 'public' }, 'connection')
  expect(opened.decisions.at(-1)).toEqual(['mcp.set_visibility', 'allowed', unit, 'agent'])
  await page.reload()
  await expect(page.locator('main')).toContainText('Public')
  await shot('public')
  expect((await tool('set_visibility', { visibility: 'private' })).value.error).toBeUndefined()

  // Without its power, neither opens it again.
  await forge.demo('contextual-reduced')
  const refused = await tool('set_visibility', { visibility: 'public' })
  expect(refused.value).toMatchObject({ error: 'forbidden', reason: 'power_missing' })
  expect(refused.decisions.at(-1)).toEqual(['mcp.set_visibility', 'denied', unit, 'agent'])
  await page.goto(document)
  await page.locator('.forge-detail__access summary').click()
  await expect(page.locator('.forge-detail__access option[value="public"]')).toBeDisabled()
  await shot('reduced')

  // Detached from the unit, neither reaches it; an outage is told as an outage to both.
  await forge.demo('contextual-detached')
  expect((await read()).value.error).toBe('not_found')
  expect((await page.goto(document))?.status()).toBe(404)
  await shot('detached')
  await forge.demo('contextual-outage')
  expect((await read()).value.error).toBe('unavailable')
  expect((await page.goto(document))?.status()).toBe(503)
  await shot('outage')

  await forge.demo('contextual-sharing')
  expect((await read()).value.access).toBe('manager')
  expect((await page.goto(document))?.status()).toBe(200)
})
