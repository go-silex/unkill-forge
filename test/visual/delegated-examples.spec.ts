import { expect } from '@playwright/test'
import { manage, test } from './fixture'
import { focused, noOverflow, pick } from './theme-checks'

// One signed-in person in Chromium, their consented connection and their API token, on one installation of
// the delegated contract: what one changes the others read, and one withdrawal reaches them all. English on
// desktop, French on a narrow screen.
test('a browser, a connection and a token share one authority, one document and one audit', async ({
  page,
  forge,
}, testInfo) => {
  const french = testInfo.project.name === 'mobile'
  const shot = async (name: string) => {
    await noOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
    })
  }
  type Told = {
    value: { access?: string; error?: string; reason?: string; visibility?: string }
    decisions: [operation: string, outcome: string, context: string | null, kind: string][]
  }
  const slug = 'river-atlas'
  const tool = async (name: string, args = {}, agent: 'token' | 'connection' = 'token') =>
    (await forge.tool(name, { slug, ...args }, agent)) as Told
  // Both agents read the document; what they learn of its access must agree.
  const read = async () => {
    const [byToken, byConnection] = [await tool('get_artefact'), await tool('get_artefact', {}, 'connection')]
    const learned = ({ value }: Told) => [value.access, value.error, value.visibility]
    expect(learned(byConnection)).toEqual(learned(byToken))
    return byConnection
  }
  const document = `${manage}/view/${slug}?_forge_room=1&panel=share`
  const unit = 'ctx-unit-a'

  // The person opens the document to the public with the keyboard; their agents read the result.
  await forge.demo('delegated-sharing')
  forge.mode('delegated')
  expect((await read()).value).toMatchObject({ access: 'manager', visibility: 'private' })
  await page.goto(`${manage}/view/${slug}?panel=share`)
  const access = page.locator('.forge-detail__access')
  await focused(access.locator('summary'), page)
  await page.keyboard.press('Enter')
  await pick(page, access.locator('select[name="visibility"]'), /^Public/)
  await shot('before')
  await access.locator('button[value="review-access"]').focus()
  await page.keyboard.press('Enter')
  const effect = page.locator('#forge-room-panel-share .forge-table')
  await expect(effect).toContainText('→ Public')
  await expect(effect).not.toContainText(french ? 'Accès interne' : 'Internal access')
  await shot('review')
  await page.locator('button[value="access"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.forge-notice[role="status"]').first()).toBeVisible()
  await shot('saved')
  const opened = await read()
  expect(opened.value.visibility).toBe('public')
  expect(opened.decisions).toContainEqual(['manage.artefact_action', 'allowed', unit, 'human'])

  // The agent closes it; the person's next page shows it.
  const closed = await tool('set_visibility', { visibility: 'private' }, 'connection')
  expect(closed.decisions.at(-1)).toEqual(['mcp.set_visibility', 'allowed', unit, 'agent'])
  await page.reload()
  await expect(page.locator('.forge-room__access')).not.toContainText('Public')
  await shot('private')

  // Without its power, neither opens it again.
  await forge.demo('delegated-reduced')
  const refused = await tool('set_visibility', { visibility: 'public' })
  expect(refused.value).toMatchObject({ error: 'forbidden', reason: 'power_missing' })
  expect(refused.decisions.at(-1)).toEqual(['mcp.set_visibility', 'denied', unit, 'agent'])
  await page.goto(document)
  await page.locator('.forge-detail__access summary').click()
  await expect(page.locator('.forge-detail__access option[value="public"]')).toBeDisabled()
  await shot('reduced')

  // Detached from the unit, neither reaches it; an outage is told as an outage to both.
  await forge.demo('delegated-detached')
  expect((await read()).value.error).toBe('not_found')
  expect((await page.goto(document))?.status()).toBe(404)
  await shot('detached')
  await forge.demo('delegated-outage')
  expect((await read()).value.error).toBe('unavailable')
  expect((await page.goto(document))?.status()).toBe(503)
  await shot('outage')

  await forge.demo('delegated-sharing')
  expect((await read()).value.access).toBe('manager')
  expect((await page.goto(document))?.status()).toBe(200)
})
