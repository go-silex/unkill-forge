import { expect, type Frame, type Page } from '@playwright/test'
import { manage, test } from './fixture'
import { noOverflow } from './theme-checks'

const slug = 'field-guide'
const room = `${manage}/view/${slug}`
const style = '<style>body{font:16px/1.5 sans-serif;margin:24px}section{min-height:110vh}</style>'
const north =
  '<section id="north"><h2>North route</h2><p>On the north crossing, the ferry stays on schedule for the spring survey of the estuary.</p></section>'
// The passage ends a block several frames tall, so showing it must scroll past the block's start.
const tides = 'Tide tables follow the moon. '.repeat(150)
const south = (extra = '') =>
  `<section id="south"><h2>South route</h2><p>${tides}On the south crossing, the ferry stays on schedule for the autumn survey of the estuary.</p>${extra}</section>`
const page1 = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Field guide</title>${style}</head><body>${body}</body></html>`
const indexV1 = page1(`<h1>Field guide</h1>${north}${south()}<p><a href="appendix.html">Appendix</a></p>`)
const indexV2 = page1(
  `<h1>Field guide</h1><p>Routes are listed by season.</p>${south('<p>New ferry times apply.</p>')}${north}<p><a href="appendix.html">Appendix</a></p>`,
)
const appendix = (kept: boolean) =>
  page1(
    `<h1>Appendix</h1><p>Each crossing stays on schedule unless the river rises.</p>${
      kept ? '<p>Every crossing needs two guides on duty.</p>' : ''
    }<p><a href="index.html">Back to the guide</a></p>`,
  )

type Painted = { text: string; within: string; visible: boolean }

function artefact(page: Page, path: string) {
  return page.waitForEvent('framenavigated', {
    predicate: (frame) => new URL(frame.url()).pathname === `/a/${slug}/${path}`,
  })
}
function shown(page: Page): Frame {
  const frame = page.frame({ url: (url) => url.pathname.startsWith(`/a/${slug}/`) })
  if (!frame) throw new Error('The artefact frame is not loaded')
  return frame
}
async function selectText(frame: Frame, within: string, phrase: string) {
  await frame.evaluate(
    ([within, phrase]) => {
      const host = document.querySelector(within)
      if (!host) throw new Error(`Missing ${within}`)
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(phrase)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + phrase.length)
        const selection = getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        return
      }
      throw new Error(`Missing ${phrase}`)
    },
    [within, phrase] as const,
  )
}
function painted(frame: Frame): Promise<Painted[]> {
  return frame.evaluate(() => {
    const ranges = [...(CSS.highlights.get('forge-guest') ?? [])] as Range[]
    return ranges.map((range) => {
      const el = range.startContainer.parentElement as Element
      const box = range.getBoundingClientRect()
      return {
        text: range.toString(),
        within: el.closest('section')?.id ?? el.tagName.toLowerCase(),
        visible: box.top >= 0 && box.bottom <= innerHeight,
      }
    })
  })
}

test('comments anchor to selected text on pages without slides', async ({ page, forge }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  const capture = (name: string, fullPage = false) =>
    page.screenshot({ path: testInfo.outputPath(name), fullPage })
  const publish = (expectedRevision: number, kept: boolean, index: string) =>
    forge.tool('publish', {
      slug,
      title: 'Field guide',
      mode: 'replace',
      expectedRevision,
      audience: { internalAccess: 'reader' },
      files: [
        { path: 'index.html', content: index },
        { path: 'appendix.html', content: appendix(kept) },
      ],
    })
  expect(await publish(0, true, indexV1)).toMatchObject({ revision: 1 })

  const panel = page.locator('.forge-room__panel')
  const target = panel.locator('select[name="forge-comment-target"]')
  const quote = panel.locator('.forge-comments__composer [data-selection]')
  const threads = panel.locator('.forge-comments__threads')
  const orphans = panel.locator('.forge-comments__orphans')
  const selectionOption = target.locator('option[value="selection"]')
  const slideOption = target.locator('option[value="slide"]')
  const thread = (body: string) => panel.locator('li[data-thread]', { hasText: body })
  const showPassage = async () => {
    // Wait for the guest's placement: a thread still locating is not selectable.
    const place = thread('Confirm the autumn date.').locator('[data-action="show"]')
    await expect(place).toHaveText(mobile ? 'Dans le document' : 'In the document')
    await place.click()
  }

  let loaded = artefact(page, '')
  await page.goto(room)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await loaded
  await expect(target).toHaveValue('artefact')
  await expect(selectionOption).toBeDisabled()
  await expect(slideOption).toBeDisabled()
  await expect(panel.locator('[data-filter="where"]')).toBeHidden()
  await capture('page-before-selection.png', mobile)

  // The same words appear in both sections; only the south context identifies this passage.
  await selectText(shown(page), '#south p', 'stays on schedule')
  await expect(target).toHaveValue('selection')
  await expect(quote).toBeVisible()
  await expect(quote).toHaveText('stays on schedule')
  await expect(slideOption).toBeDisabled()
  await expect(target.locator('option:not([disabled])')).toHaveText([
    mobile ? 'Tout le document' : 'Whole document',
    mobile ? 'Le texte sélectionné' : 'Selected text',
  ])
  await noOverflow(page)
  await capture('page-selection.png', mobile)
  await panel.locator('.forge-comments__composer textarea[name="body"]').fill('Confirm the autumn date.')
  const posted = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url() === `${room}/comments`,
  )
  await panel.locator('.forge-comments__composer button[type="submit"]').click()
  const stored = (await (await posted).json()) as { id: string; target: Record<string, unknown> }
  await expect(thread('Confirm the autumn date.')).toBeVisible()
  expect(stored.target).toMatchObject({
    path: 'index.html',
    quote: { type: 'TextQuoteSelector', exact: 'stays on schedule' },
  })
  expect(stored.target).not.toHaveProperty('slide')
  expect(JSON.stringify(stored.target)).toContain('south crossing')
  const listed = (await forge.tool('list_comments', { slug })) as {
    threads: { id: string; target: unknown }[]
  }
  expect(listed.threads.find((item) => item.id === stored.id)?.target).toEqual(stored.target)

  // Another document of the same artefact, with no named sections and the same words.
  loaded = artefact(page, 'appendix.html')
  await shown(page).locator('a[href="appendix.html"]').click()
  await loaded
  await expect(async () => {
    await selectText(shown(page), 'body', 'needs two guides')
    await expect(quote).toHaveText('needs two guides', { timeout: 1000 })
  }).toPass()
  await expect(painted(shown(page))).resolves.toEqual([])
  await panel.locator('select[name="forge-comment-scope"]').selectOption('shared')
  await panel.locator('.forge-comments__composer textarea[name="body"]').fill('Who is the second guide?')
  await panel.locator('.forge-comments__composer button[type="submit"]').click()
  await expect(thread('Who is the second guide?')).toBeVisible()
  await expect
    .poll(() => painted(shown(page)))
    .toEqual([expect.objectContaining({ text: 'needs two guides' })])

  // Reopen the room on the entry page: the selection is gone and the thread finds its passage.
  loaded = artefact(page, '')
  await page.reload()
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
  await loaded
  await expect(target).toHaveValue('artefact')
  await expect(quote).toBeHidden()
  await expect(thread('Who is the second guide?')).toContainText('appendix.html')
  await expect.poll(() => shown(page).evaluate(() => scrollY)).toBe(0)
  await showPassage()
  await expect
    .poll(() => painted(shown(page)))
    .toEqual([{ text: 'stays on schedule', within: 'south', visible: true }])
  await capture('page-reopened.png')

  // A revision moves the passage and removes the appendix one.
  expect(await publish(1, false, indexV2)).toMatchObject({ revision: 2 })
  loaded = artefact(page, '')
  await page.reload()
  await loaded
  await showPassage()
  await expect
    .poll(() => painted(shown(page)))
    .toEqual([{ text: 'stays on schedule', within: 'south', visible: true }])
  loaded = artefact(page, 'appendix.html')
  await shown(page).locator('a[href="appendix.html"]').click()
  await loaded
  await expect(orphans).toBeVisible()
  await expect(orphans).toContainText('Who is the second guide?')
  await expect(threads).not.toContainText('Who is the second guide?')
  await expect.poll(() => painted(shown(page))).toEqual([])
  await capture('page-orphaned.png', mobile)
})
