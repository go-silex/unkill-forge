import { expect, type Locator, type Page } from '@playwright/test'
import { manage, test } from './fixture'

const groupPage = (slug: string) => `${manage}/groups/${slug}`

async function openAction(page: Page, action: string) {
  const submit = page.locator(`button[type="submit"][value="${action}"]`)
  const control = page.locator('.forge-action').filter({ has: submit })
  await control.locator('button[popovertarget]').first().click()
  return { control, submit }
}

async function nativeSubmit(page: Page, submit: Locator, status: number) {
  const response = page.waitForResponse((response) => response.request().method() === 'POST')
  await submit.click()
  expect((await response).status()).toBe(status)
}

test('native binding forms preserve opaque directory keys', async ({ page, forge }) => {
  await forge.demo('bindings')
  forge.mode('bindings')
  await page.goto(groupPage('manual-team'))
  let link = await openAction(page, 'link-directory')
  await link.control.locator('[name="externalType"]').fill('unit')
  await link.control.locator('[name="externalId"]').focus()
  await page.keyboard.insertText('first\nsecond')
  await nativeSubmit(page, link.submit, 400)

  await page.goto(groupPage('manual-team'))
  link = await openAction(page, 'link-directory')
  const externalId = '😀'.repeat(256)
  await link.control.locator('[name="externalType"]').fill('unit')
  await link.control.locator('[name="externalId"]').focus()
  await page.keyboard.insertText(externalId)
  await expect(link.control.locator('[name="externalId"]')).toHaveValue(externalId)
  await nativeSubmit(page, link.submit, 303)
  await expect(page.getByText(externalId, { exact: true })).toBeVisible()

  const syncedPage = groupPage('directory-team')
  const stale = await page.context().newPage()
  try {
    await stale.goto(syncedPage)
    const staleUnlink = await openAction(stale, 'unlink-directory')
    await page.goto(syncedPage)
    for (const slug of ['directory-renamed', 'directory-team']) {
      const rekey = await openAction(page, 'rekey-directory')
      await rekey.control.locator('[name="slug"]').fill(slug)
      await nativeSubmit(page, rekey.submit, 303)
      await expect(page).toHaveURL((url) => url.pathname === `/groups/${slug}`)
    }
    await nativeSubmit(stale, staleUnlink.submit, 409)
    const unlink = await openAction(page, 'unlink-directory')
    await nativeSubmit(page, unlink.submit, 303)
    await expect(page.locator('button[value="link-directory"]')).toBeAttached()
  } finally {
    await stale.close()
  }
})
