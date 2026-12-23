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
  // Bound the walk so a skipped or unreachable target fails without wrapping forever.
  for (let step = 0; step < 40; step++) {
    await page.keyboard.press('Tab')
    if (await locator.evaluate((element) => element.matches(':focus-visible'))) break
  }
  await expect(locator).toBeFocused()
  await expect(locator).toBeInViewport()
  await expect(locator).toHaveCSS('outline-style', 'solid')
  await expect(locator).not.toHaveCSS('outline-width', '0px')
  await contrast(locator, 'outline')
}

// Resolve the rendered colours against their composited backdrop, not declared tokens.
export async function contrast(locator: Locator, target: 'text' | 'outline' = 'text') {
  await expect(locator).toBeVisible()
  const ratio = await locator.evaluate((element, target) => {
    const ink = getComputedStyle(element)
    if (target === 'outline' && (!element.matches(':focus-visible') || Number(ink.opacity) !== 1))
      throw new Error('Expected a visible keyboard focus indicator')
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
    // The Forge focus ring sits outside the control, on its parent's background.
    const backdrop = target === 'outline' ? element.parentElement : element
    for (let node: Element | null = backdrop; node; node = node.parentElement) {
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
    const [r, g, b, alpha] = color(target === 'outline' ? ink.outlineColor : ink.color)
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
  }, target)
  expect(ratio).toBeGreaterThanOrEqual(target === 'outline' ? 3 : 4.5)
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
  await readyForCapture(page)
  await page.screenshot({
    path: `test-results/themes/${theme}/${project}/${surface}.png`,
    animations: 'disabled',
  })
}

// Moves a focused native select to an option with the keyboard alone.
export async function pick(page: Page, select: Locator, label: string | RegExp) {
  await select.focus()
  const steps = await select.evaluate(
    (element, wanted) => {
      const { options, selectedIndex } = element as HTMLSelectElement
      const pattern = new RegExp(wanted.source, wanted.flags)
      return Array.from(options).findIndex(({ text }) => pattern.test(text)) - selectedIndex
    },
    label instanceof RegExp ? { source: label.source, flags: label.flags } : { source: label, flags: '' },
  )
  for (let step = 0; step < Math.abs(steps); step++)
    await page.keyboard.press(steps > 0 ? 'ArrowDown' : 'ArrowUp')
  await expect(select.locator('option:checked')).toHaveText(label)
}
