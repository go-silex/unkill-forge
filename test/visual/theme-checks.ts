import { expect, type Locator, type Page } from '@playwright/test'

export async function noOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true)
}

export async function wrapped(locator: Locator) {
  await expect(locator).toBeVisible()
  const layout = await locator.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const style = getComputedStyle(element)
    return {
      lines: range.getClientRects().length,
      overflow: style.overflow,
      whiteSpace: style.whiteSpace,
    }
  })
  expect(layout.lines).toBeGreaterThan(1)
  expect(layout.overflow).not.toBe('hidden')
  expect(layout.whiteSpace).not.toBe('nowrap')
}

export async function focused(locator: Locator, page: Page) {
  await page.keyboard.press('Tab')
  await locator.focus()
  await expect(locator).toBeFocused()
  await expect(locator).toHaveCSS('outline-style', 'solid')
  await expect(locator).not.toHaveCSS('outline-width', '0px')
}

// Resolve the actual text and composited backgrounds, not the theme's declared tokens.
export async function contrast(locator: Locator) {
  await expect(locator).toBeVisible()
  const ratio = await locator.evaluate((element) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas is unavailable')
    const color = (value: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = value
      context.fillRect(0, 0, 1, 1)
      return Array.from(context.getImageData(0, 0, 1, 1).data, (channel) => channel / 255)
    }
    const layers: number[][] = []
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1)
        throw new Error('Contrast requires a solid, opaque text backdrop')
      const background = color(style.backgroundColor)
      layers.push(background)
      if (background[3] === 1) break
    }
    let background = [1, 1, 1]
    for (const [r, g, b, alpha] of layers.reverse()) {
      background = [
        r * alpha + background[0] * (1 - alpha),
        g * alpha + background[1] * (1 - alpha),
        b * alpha + background[2] * (1 - alpha),
      ]
    }
    const [r, g, b, alpha] = color(getComputedStyle(element).color)
    const foreground = [
      r * alpha + background[0] * (1 - alpha),
      g * alpha + background[1] * (1 - alpha),
      b * alpha + background[2] * (1 - alpha),
    ]
    const luminance = (channels: number[]) => {
      const linear = channels.map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      )
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }
    const a = luminance(foreground)
    const bkg = luminance(background)
    return (Math.max(a, bkg) + 0.05) / (Math.min(a, bkg) + 0.05)
  })
  expect(ratio).toBeGreaterThanOrEqual(4.5)
}

export async function readyForCapture(page: Page) {
  await noOverflow(page)
  for (const frame of page.frames()) {
    await frame.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        Array.from(document.images)
          .filter((image) => {
            const box = image.getBoundingClientRect()
            return box.width > 0 && box.top < innerHeight && box.bottom > 0
          })
          .map((image) => image.decode()),
      )
    })
  }
  await page.mouse.move(0, 0)
}

export async function capture(page: Page, theme: string, project: string, surface: string) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.scrollTo(0, 0)
  })
  await readyForCapture(page)
  await page.screenshot({
    path: `test-results/themes/${theme}/${project}/${surface}.png`,
    animations: 'disabled',
  })
}
