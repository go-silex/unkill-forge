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
      lines: new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size,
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
export async function contrast(
  locator: Locator,
  target: 'text' | 'outline' = 'text',
  least = target === 'outline' ? 3 : 4.5,
) {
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
    // Each layer is every colour it can show: its background, under each colour of a gradient.
    const layers: number[][][] = []
    // The Forge focus ring sits outside the control, on its parent's background.
    const backdrop = target === 'outline' ? element.parentElement : element
    for (let node: Element | null = backdrop; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.backgroundImage.includes('url(') || Number(style.opacity) !== 1)
        throw new Error('Contrast requires an opaque text backdrop without a picture')
      const background = color(style.backgroundColor)
      const stops = style.backgroundImage.match(/(?:rgba?|color|oklab)\([^()]*\)/g) ?? []
      if (/gradient/.test(style.backgroundImage) && !stops.length) throw new Error('Unreadable gradient')
      if (stops.length) layers.push([[0, 0, 0, 0], ...stops.map(color)])
      layers.push([background])
      if (background[3] === 1) break
    }
    const over = ([r, g, b, alpha]: number[], below: number[]) => [
      r * alpha + below[0] * (1 - alpha),
      g * alpha + below[1] * (1 - alpha),
      b * alpha + below[2] * (1 - alpha),
    ]
    let backgrounds = [[1, 1, 1]]
    for (const layer of layers.reverse())
      backgrounds = backgrounds.flatMap((below) => layer.map((above) => over(above, below)))
    const front = color(target === 'outline' ? ink.outlineColor : ink.color)
    const luminance = (channels: number[]) => {
      const linear = channels.map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      )
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }
    const pairs = backgrounds.map((background) => [luminance(over(front, background)), luminance(background)])
    // Lighter than one colour of a gradient and darker than another: unreadable in between.
    if (new Set(pairs.map(([text, back]) => text > back)).size > 1) return 1
    // The least readable place decides.
    return Math.min(
      ...pairs.map(([text, back]) => (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05)),
    )
  }, target)
  expect(ratio).toBeGreaterThanOrEqual(least)
}

export async function readyForCapture(page: Page) {
  await noOverflow(page)
  // Chromium can refuse to decode an image of a list that was just replaced, then show it. An image that
  // stays broken still fails, by its address.
  for (const frame of page.frames()) {
    const undecoded = () =>
      frame.evaluate(async () => {
        await document.fonts.ready
        const visible = Array.from(document.images).filter((image) => {
          const box = image.getBoundingClientRect()
          return box.width > 0 && box.top < innerHeight && box.bottom > 0
        })
        const failed = await Promise.all(
          visible.map((image) =>
            image.decode().then(
              () => [],
              () => [image.src],
            ),
          ),
        )
        return failed.flat()
      })
    await expect.poll(undecoded, { message: 'every visible image decodes' }).toEqual([])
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
