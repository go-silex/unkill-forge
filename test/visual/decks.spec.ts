import { readFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'
import { manage, read, test } from './fixture'

// Comment anchors across revisions of the synthetic decks in examples/decks.
// Each deck gets a quote on a unique passage, a quote on a footer repeated on
// every slide, and a slide comment. Revision 2 inserts a slide in front and
// swaps the last two; revision 3 removes the unique passage.

const headings = { opening: 'Morning survey', method: 'Method', results: 'Results' } as const
const passage = '<p>The tide turned an hour earlier than the chart predicted.</p>\n'
const bodies = {
  passage: 'On the tide passage',
  footer: 'On the repeated footer',
  slide: 'On the method slide',
}
type Place = { place: string; label: string }
type Observed = Record<keyof typeof bodies, Place>

function sections(html: string) {
  const found = [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)]
  const first = found[0]
  const last = found.at(-1)
  if (!first || !last || first.index === undefined || last.index === undefined)
    throw new Error('Expected slide sections')
  const by = (heading: string) => {
    const hit = found.find((match) => match[0].includes(`>${heading}</h`))
    if (!hit) throw new Error(`Missing slide ${heading}`)
    return hit[0]
  }
  return { by, head: html.slice(0, first.index), tail: html.slice(last.index + last[0].length) }
}

// Agenda, opening, results, method. The agenda copies the opening's markup, footer included.
function reorder(html: string) {
  const { by, head, tail } = sections(html)
  const opening = by(headings.opening)
  const agenda = opening
    .replace(/^<section\b[^>]*>/, (tag) => tag.replaceAll('opening', 'agenda'))
    .replace(/<h1>[\s\S]*?<\/p>/, '<h2>Agenda</h2>\n<p>Three stops along the shore.</p>')
  return head + [agenda, opening, by(headings.results), by(headings.method)].join('\n') + tail
}

function withoutPassage(html: string) {
  if (!html.includes(passage)) throw new Error('Expected the unique passage')
  return html.replace(passage, '')
}

async function ready(page: Page) {
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
}

const artefact = (page: Page) => page.frameLocator('.forge-room__frame').frameLocator('#forge-guest-artefact')

// A pointer selection inside one element still ends with a click on that element.
async function drag(page: Page, target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw new Error('Expected a visible passage')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 1, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, y, { steps: 8 })
  await page.mouse.up()
}

async function post(page: Page, target: 'selection' | 'slide', body: string) {
  const composer = page.locator('.forge-comments__composer')
  await expect(composer.locator(`option[value="${target}"]`)).toBeEnabled()
  await composer.locator('select[name="forge-comment-target"]').selectOption(target)
  await composer.locator('textarea[name="body"]').fill(body)
  await composer.locator('button[type="submit"]').click()
  await expect(page.locator('.forge-comments__threads')).toContainText(body)
}

async function observe(page: Page): Promise<Observed> {
  const threads = page.locator('.forge-room__panel .forge-thread')
  await expect(threads).toHaveCount(3)
  await expect(page.locator('.forge-room__panel .forge-thread[data-place="pending"]')).toHaveCount(0)
  const seen: Partial<Observed> = {}
  for (const [name, body] of Object.entries(bodies) as [keyof typeof bodies, string][]) {
    const thread = threads.filter({ hasText: body })
    seen[name] = {
      place: (await thread.getAttribute('data-place')) ?? '',
      label: (await thread.locator('.forge-thread__place').textContent()) ?? '',
    }
  }
  return seen as Observed
}

// Text and slide heading of every range the guest highlights.
async function highlights(page: Page, slug: string) {
  const frame = page.frames().find((item) => item.url().startsWith(`${read}/a/${slug}/`))
  if (!frame) throw new Error('Expected the artefact frame')
  return frame.evaluate(() =>
    [...(CSS.highlights.get('forge-guest') ?? [])]
      .map((range) => {
        const node = range.startContainer
        const host = node instanceof Element ? node : node.parentElement
        return `${host?.closest('section')?.querySelector('h1, h2')?.textContent}: ${range.toString().trim().split('\n')[0]}`
      })
      .sort(),
  )
}

const slide = (n: number): Place => ({ place: 'slide', label: `Slide ${n}` })
const orphaned: Place = { place: 'orphaned', label: 'Orphaned' }

const decks = [
  // Stable unique keys: each comment follows its slide.
  {
    name: 'forgedeck',
    reordered: { passage: slide(2), footer: slide(4), slide: slide(4) },
    painted: ['Method: Method', 'Method: Questions welcome'],
  },
  {
    name: 'attribute',
    reordered: { passage: slide(2), footer: slide(4), slide: slide(4) },
    painted: ['Method: Method', 'Method: Questions welcome'],
  },
  // Positional fallback: the slide comment and the quote on the repeated footer
  // stay at position 2, now the opening slide. The unique passage still follows its text.
  {
    name: 'positions',
    reordered: { passage: slide(2), footer: slide(2), slide: slide(2) },
    painted: ['Morning survey: Morning survey', 'Morning survey: Questions welcome'],
  },
  {
    name: 'duplicate-keys',
    reordered: { passage: slide(2), footer: slide(2), slide: slide(2) },
    painted: ['Morning survey: Morning survey', 'Morning survey: Questions welcome'],
  },
] as const

for (const deck of decks) {
  test(`deck comments across revisions · ${deck.name}`, async ({ page, forge }, info) => {
    test.skip(info.project.name === 'mobile', 'A pointer drag selection is a desktop gesture.')
    const slug = `deck-${deck.name}`
    const room = `${manage}/view/${slug}`
    const html = await readFile(`examples/decks/${deck.name}.html`, 'utf8')
    const active = artefact(page).locator('.slide.active')
    await forge.publish(slug, html, 0)
    await page.goto(room)
    await ready(page)
    await expect(active.locator('h1')).toHaveText(headings.opening)

    // Finishing a drag selection keeps the slide; a plain click still advances.
    await drag(page, active.getByText('The tide turned'))
    await expect(active.locator('h1')).toHaveText(headings.opening)
    await expect(page.locator('.forge-comments__composer [data-selection]')).toContainText('tide turned')
    await post(page, 'selection', bodies.passage)
    await active.locator('h1').click()
    await expect(active.locator('h2')).toHaveText(headings.method)
    await drag(page, active.getByText('Questions welcome'))
    await expect(active.locator('h2')).toHaveText(headings.method)
    await post(page, 'selection', bodies.footer)
    await post(page, 'slide', bodies.slide)
    expect(await observe(page)).toEqual({ passage: slide(1), footer: slide(2), slide: slide(2) })

    await forge.publish(slug, reorder(html), 1)
    await page.reload()
    await ready(page)
    expect(await observe(page)).toEqual(deck.reordered)
    expect(await highlights(page, slug)).toEqual(
      [...deck.painted, 'Morning survey: The tide turned an hour earlier than the chart predicted.'].sort(),
    )

    await forge.publish(slug, withoutPassage(reorder(html)), 2)
    await page.reload()
    await ready(page)
    expect(await observe(page)).toEqual({ ...deck.reordered, passage: orphaned })
    await expect(page.locator('.forge-room__panel')).toContainText(bodies.passage)
  })
}

test('a scrolling page reports section anchors, not slides', async ({ page, forge }, info) => {
  test.skip(info.project.name === 'mobile', 'Covered by the desktop deck comparison.')
  await forge.publish('deck-page', await readFile('examples/decks/page.html', 'utf8'), 0)
  await page.goto(`${manage}/view/deck-page`)
  await ready(page)
  await expect(artefact(page).locator('#method h2')).toHaveText(headings.method)
  await expect(page.locator('#forge-room-position')).toBeHidden()
  await expect(page.locator('.forge-comments__filter[data-filter="where"]')).toBeHidden()
  await expect(page.locator('.forge-comments__composer option[value="slide"]')).toBeDisabled()
})
