import { expect, type Locator, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import type { Identity, Theme } from './protocol'
import { capture, contrast, noOverflow } from './theme-checks'

// One interface: the same path, the same screens and the same actions with every reference theme, in light
// and dark, on a wide screen and a phone, with the keyboard alone, with and without JavaScript.
const themes: Theme[] = ['atlas', 'press', 'relay']
const managing = {
  share: ['access', 'create-share'],
  details: ['archive', 'delete', 'family', 'rename', 'tags', 'title', 'transfer'],
}
const reading = { share: [], details: [] }
// What each person may do on the same document, and whether they administer the instance.
const people: {
  who: string
  identity: Identity
  actions: typeof managing
  inside: boolean
  administers: boolean
}[] = [
  { who: 'owner', identity: 'publisher', actions: managing, inside: true, administers: false },
  { who: 'administrator', identity: 'admin', actions: managing, inside: true, administers: true },
  { who: 'reader', identity: 'colleague', actions: reading, inside: true, administers: false },
  { who: 'external', identity: 'reader', actions: reading, inside: false, administers: false },
]

// Reaches a control with Tab alone, checks that its focus shows, then activates it.
async function press(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  for (let step = 0; step < 60; step++) {
    if (await target.evaluate((element) => element.matches(':focus-visible'))) break
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
  await expect(target).not.toHaveCSS('outline-style', 'none')
  await page.keyboard.press('Enter')
}

// The actions a person can reach: the button itself shows, or what opens its popover or closed section does.
const offered = (panel: Locator) =>
  panel.locator('button[name="action"]').evaluateAll((buttons) => {
    const reachable = buttons.filter((button) => {
      const popover = button.closest('[popover]')
      const control = popover ? document.querySelector(`[popovertarget="${popover.id}"]`) : button
      const closed = control?.closest('details:not([open])')
      return (closed ? closed.querySelector('summary') : control)?.checkVisibility({
        visibilityProperty: true,
      })
    })
    return [...new Set(reachable.map((button) => (button as HTMLButtonElement).value))].sort()
  })

for (const javaScriptEnabled of [true, false])
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled })

    for (const theme of themes)
      test(`${theme} · every person, screen and colour scheme`, async ({ page, forge }, info) => {
        test.setTimeout(180_000)
        const mobile = info.project.name === 'mobile'
        if (!mobile) await page.setViewportSize({ width: 1440, height: 900 })
        forge.mode(`${theme}-folders`)
        await forge.demo('roles')
        for (const colorScheme of ['light', 'dark'] as const)
          for (const { who, identity, actions, inside, administers } of people) {
            await page.emulateMedia({ colorScheme })
            await forge.firstUse(identity)
            const shot = (surface: string) =>
              capture(
                page,
                theme,
                `${javaScriptEnabled ? 'roles' : 'roles-no-js'}/${info.project.name}-${colorScheme}`,
                `${who}-${surface}`,
              )
            const heading = page.getByRole('heading', { level: 1 })

            await page.goto(`${manage}/`)
            await expect(page.locator('.forge-folder__name')).toHaveText(['acme', 'beta'])
            await contrast(heading.locator('span').last())
            await shot('home')
            await press(page, page.locator('.forge-folder').first())
            await expect(heading).toHaveText('acme')
            await contrast(heading.locator('span').last())
            // The folder holds its own document and not the other one.
            await expect(page.locator('a[href="/view/acme-plan"]:visible').first()).toBeVisible()
            await expect(page.locator('a[href="/view/beta-brief"]')).toHaveCount(0)
            await shot('folder')

            // From the home page, one activation opens a recent document.
            await page.goto(`${manage}/`)
            await press(page, page.locator('a[href="/view/acme-plan"]:visible').first())
            const bar = page.locator('.forge-room__bar')
            const status = page.locator('#forge-room-status')
            if (javaScriptEnabled) await expect(status).toHaveAttribute('data-state', 'ready')
            // The first opening hands the session to the read host, which takes a click without JavaScript.
            else if (!(await bar.isVisible())) await press(page, page.getByRole('button'))
            await expect(bar).toBeVisible()
            await expect(page.locator('.forge-room__panel:visible')).toHaveCount(0)
            await shot('document')
            const opened = { name: 'Acme plan', level: 1 }
            if (javaScriptEnabled)
              await expect(
                page
                  .frameLocator('#forge-room-guest')
                  .frameLocator('iframe')
                  .first()
                  .getByRole('heading', opened),
              ).toBeVisible()

            for (const name of ['comments', 'share', 'details'] as const) {
              await press(page, page.locator(`#forge-room-${name}`))
              const panel = page.locator(`#forge-room-panel-${name}`)
              await expect(panel).toBeVisible()
              await expect(page.locator('.forge-room__panel:visible')).toHaveCount(1)
              await contrast(panel.getByRole('heading').first())
              if (name === 'comments') {
                // Someone inside writes to the team and may choose to show it outside; someone outside may not.
                await expect(panel.locator('.forge-comments__composer')).toHaveAttribute(
                  'data-scope',
                  inside ? 'internal' : 'shared',
                )
                const outside = panel.getByRole('checkbox', { includeHidden: true })
                await expect(outside).toHaveCount(inside ? 1 : 0)
                if (javaScriptEnabled) {
                  await expect(panel.locator('textarea[name="body"]').first()).toBeVisible()
                  if (inside) await expect(outside).toBeVisible()
                } else await expect(panel.locator('noscript p')).toBeVisible()
              } else expect(await offered(panel), `${who} ${name}`).toEqual(actions[name])
              await shot(name)
            }

            // Without JavaScript the bar links to the document itself.
            if (!javaScriptEnabled) {
              await press(page, page.locator('.forge-room__bar noscript a'))
              await expect(page.getByRole('heading', opened)).toBeVisible()
              await shot('document-direct')
            }

            // The entry shows to an administrator alone, and the page refuses everyone else.
            await page.goto(`${manage}/`)
            if (mobile) await press(page, page.locator('.forge-drawer summary').first())
            const entry = page.locator('.forge-nav__admin a:visible')
            await expect(entry).toHaveCount(administers ? 1 : 0)
            if (administers) {
              await press(page, entry)
              await expect(page).toHaveURL(`${manage}/admin`)
              await expect(page.locator('.forge-places a')).toHaveCount(6)
              await contrast(heading.locator('span').last())
              await shot('administration')
            } else expect((await page.goto(`${manage}/admin`))?.status()).toBe(403)
            await noOverflow(page)
          }
      })
  })
