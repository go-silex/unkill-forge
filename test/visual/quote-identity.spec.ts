import { readFile } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'
import { manage, test } from './fixture'

// A quote returns to the passage it was posted on or is orphaned; it never moves to an identical copy.
const exact = 'same level at each check'
const text = `Logbook entry. The gauge read the ${exact} along the pier, and the crew noted it twice.`
const pier = (name: string, id = false) =>
  `<section${id ? ` id="${name.toLowerCase()}"` : ''}><h2>${name} pier</h2><p>${text}</p></section>`
const page1 = (...sections: string[]) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Gauge log</title></head><body><h1>Gauge log</h1>${sections.join('')}<p>Unique: the ferry left at nine sharp.</p></body></html>`
const mcp = {
  type: 'quote',
  exact,
  prefix: 'Logbook entry. The gauge read the ',
  suffix: ' along the pier, and the crew no',
  path: 'index.html',
}
type Forge = { tool(name: string, args: object): Promise<unknown> }

function shown(page: Page, slug: string) {
  const frame = page.frame({ url: (url) => url.pathname.startsWith(`/a/${slug}/`) })
  if (!frame) throw new Error('The artefact frame is not loaded')
  return frame
}
async function open(page: Page, slug: string) {
  await page.goto(`${manage}/view/${slug}`)
  await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
}
// Selects the nth passage holding the phrase and comments on it through the panel.
async function comment(page: Page, slug: string, phrase: string, body: string, nth = 0) {
  await shown(page, slug).evaluate(
    ([phrase, nth]) => {
      const holders = [...document.querySelectorAll('p, span')].filter((el) =>
        el.textContent?.includes(phrase),
      )
      const node = holders[nth]?.firstChild
      if (!node) throw new Error(`Missing ${phrase}`)
      const range = document.createRange()
      const at = (node.textContent ?? '').indexOf(phrase)
      range.setStart(node, at)
      range.setEnd(node, at + phrase.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
    },
    [phrase, nth] as const,
  )
  const composer = page.locator('.forge-comments__composer')
  await expect(composer.locator('[data-selection]')).toHaveText(phrase)
  await composer.locator('textarea[name="body"]').fill(body)
  await composer.locator('button[type="submit"]').click()
  await expect(page.locator('.forge-comments__threads')).toContainText(body)
}
// Each thread's heading, or orphaned, and every highlighted range.
async function settled(page: Page, slug: string) {
  await expect(page.locator('.forge-thread[data-place="pending"]')).toHaveCount(0)
  const orphans = await page
    .locator('.forge-comments__orphans .forge-thread .forge-comment__body')
    .allTextContents()
  const painted = await shown(page, slug).evaluate(() =>
    ([...(CSS.highlights.get('forge-guest') ?? [])] as Range[]).map((range) => {
      const section = range.startContainer.parentElement?.closest('section')
      return section?.querySelector('h1, h2')?.textContent ?? range.toString()
    }),
  )
  return { orphans: orphans.sort(), painted: painted.sort() }
}
const targets = async (forge: Forge, slug: string) =>
  (
    (await forge.tool('list_comments', { slug })) as { threads: { revision: number; target: unknown }[] }
  ).threads.map(({ revision, target }) => ({ revision, target }))

test('the same stored quotes and final page resolve by what the first revision held', async ({
  page,
  forge,
}) => {
  const stored: unknown[] = []
  for (const [slug, first] of [
    ['copies', page1(pier('North'), pier('South'))],
    ['renamed', page1(pier('North'))],
  ] as const) {
    await forge.publish(slug, first, 0)
    await forge.tool('add_comment', { slug, body: 'Agent', target: mcp })
    await open(page, slug)
    await comment(page, slug, exact, 'Reader')
    await forge.publish(slug, page1(pier('South')), 1)
    await open(page, slug)
    expect(await settled(page, slug)).toEqual(
      slug === 'copies'
        ? { orphans: ['Agent', 'Reader'], painted: [] }
        : { orphans: [], painted: ['South pier', 'South pier'] },
    )
    stored.push(await targets(forge, slug))
  }
  expect(stored[0]).toEqual(stored[1])
})

test('swapping, removing or adding a copy never moves a quote on a page', async ({ page, forge }) => {
  for (const named of [false, true]) {
    const slug = named ? 'named' : 'unnamed'
    const [north, south] = [pier('North', named), pier('South', named)]
    const ferry = 'ferry left at nine'
    await forge.publish(slug, page1(north, south), 0)
    await open(page, slug)
    await comment(page, slug, exact, 'Reader')
    await comment(page, slug, ferry, 'Control')
    await forge.tool('add_comment', { slug, body: 'Agent', target: mcp })
    // A change elsewhere keeps the control; swapped sections keep the reader's only by a stable ID.
    await forge.publish(slug, page1(south, north), 1)
    await open(page, slug)
    expect(await settled(page, slug)).toEqual(
      named
        ? { orphans: ['Agent'], painted: ['North pier', ferry] }
        : { orphans: ['Agent', 'Reader'], painted: [ferry] },
    )
    await forge.publish(slug, page1(south), 2)
    await open(page, slug)
    expect(await settled(page, slug)).toEqual({ orphans: ['Agent', 'Reader'], painted: [ferry] })
    // The original document again: every quote is where it was.
    await forge.publish(slug, page1(north, south), 3)
    await open(page, slug)
    expect(await settled(page, slug)).toEqual({ orphans: ['Agent'], painted: ['North pier', ferry] })
  }
  // An agent may name the element by its ID alone.
  const [north, south] = [pier('North', true), pier('South', true)]
  const id = /id="([^"]+)"/.exec(north)?.[1]
  await forge.publish('id-only', page1(north, south), 0)
  await forge.tool('add_comment', { slug: 'id-only', body: 'Agent', target: { ...mcp, element: `#${id}` } })
  await forge.publish('id-only', page1(south, north), 1)
  await open(page, 'id-only')
  expect(await settled(page, 'id-only')).toEqual({ orphans: [], painted: ['North pier'] })
  // A copy added in front takes the position of a passage that was alone.
  await forge.publish('added', page1(pier('North')), 0)
  await open(page, 'added')
  await comment(page, 'added', exact, 'Reader')
  await forge.publish('added', page1(pier('South'), pier('North')), 1)
  await open(page, 'added')
  expect(await settled(page, 'added')).toEqual({ orphans: ['Reader'], painted: [] })
})

test('a slide key tells slides apart, not copies on one slide', async ({ page, forge }) => {
  for (const deck of ['forgedeck', 'attribute']) {
    const html = await readFile(`examples/decks/${deck}.html`, 'utf8')
    const p = `<p>${text}</p>`
    const doubled = (count: number) =>
      html.replace('<h1>Morning survey</h1>', `<h1>Morning survey</h1>${p.repeat(count)}`)
    await forge.publish(deck, doubled(2), 0)
    await open(page, deck)
    await comment(page, deck, exact, 'Copy')
    await comment(page, deck, 'Questions welcome', 'Footer', 1)
    await forge.tool('add_comment', {
      slug: deck,
      body: 'Agent',
      target: { type: 'quote', exact: 'Questions welcome', slide: { key: 'results' } },
    })
    await forge.publish(deck, doubled(1), 1)
    await open(page, deck)
    const kept = { orphans: ['Copy'], painted: ['Method', 'Results'] }
    expect(await settled(page, deck)).toEqual(kept)
    // Deeper slides prove nothing more about the copies the first revision held.
    const slides = deck === 'forgedeck' ? /<main[\s\S]*<\/main>/ : /<section[\s\S]*<\/section>/
    const wrapped = doubled(1).replace(slides, '<div><div>$&</div></div>')
    expect(wrapped).toContain('<div><div><')
    await forge.publish(deck, wrapped, 2)
    await open(page, deck)
    expect(await settled(page, deck)).toEqual(kept)
  }
})

// Only the deck script knows its slides: the markup may suggest another element or another order.
test('a slide the markup misnames proves nothing', async ({ page, forge }) => {
  const [first, second] = [`<p data-key="intro">${text}</p>`, `<p>${text}</p>`]
  const other = '<section class="slide"><p>Tide table.</p></section>'
  const deck = (order: string, key: string, ...slides: string[]) =>
    `<!doctype html><html lang="en"><title>Deck</title><body>${slides.join('')}<script>
const slides = [...document.querySelectorAll('.slide')]${order}
window.ForgeDeck = { version: 1, slides: () => slides.map((el, index) => ({ el${key} })), current: () => 1, go() {}, onChange: () => () => {} }
</script></body></html>`
  const section = (...copies: string[]) => `<section class="slide">${copies.join('')}</section>`
  const cases = [
    ['child-key', { key: 'intro' }, '', ", key: index ? 'other' : 'intro'", [other]],
    ['declared-order', { index: 1 }, '.reverse()', '', []],
  ] as const
  for (const [slug, slide, order, key, rest] of cases) {
    // In reverse order, the first slide in the markup is the second one the deck declares.
    const lead = order ? [section(second)] : []
    await forge.publish(slug, deck(order, key, ...lead, section(first, second), ...rest), 0)
    const target = { type: 'quote', exact, slide }
    await forge.tool('add_comment', { slug, body: 'Agent', target })
    await forge.publish(slug, deck(order, key, ...lead, section(second), ...rest), 1)
    await open(page, slug)
    expect(await settled(page, slug)).toEqual({ orphans: ['Agent'], painted: [] })
  }
})

// The two limits of the proof: the thread and its quote stay listed, and nothing is highlighted.
test('a quote whose original text is out of reach is orphaned, not guessed', async ({ page, forge }) => {
  const ferry = 'ferry left at nine'
  const kept = async (slug: string) => {
    expect(await settled(page, slug)).toEqual({ orphans: ['Reader'], painted: [] })
    const thread = page.locator('.forge-comments__orphans .forge-thread')
    await expect(thread.locator('.forge-thread__quote')).toHaveText(ferry)
    await expect(thread.locator('.forge-comment__body')).toBeVisible()
  }
  // Text written by a script is not in the stored document.
  const scripted = (title: string) =>
    `<!doctype html><html lang="en"><title>${title}</title><body><script>document.body.append(Object.assign(document.createElement('p'), { textContent: 'The ' + 'ferry left' + ' at nine sharp.' }))</script></body></html>`
  await forge.publish('scripted', scripted('One'), 0)
  await open(page, 'scripted')
  await comment(page, 'scripted', ferry, 'Reader')
  await forge.publish('scripted', scripted('Two'), 1)
  await open(page, 'scripted')
  await kept('scripted')

  // Twenty revisions that change another file leave the page as it was, until the first is pruned.
  const slug = 'retained'
  const publish = (expectedRevision: number) =>
    forge.tool('publish', {
      slug,
      mode: 'replace',
      expectedRevision,
      ...(expectedRevision ? {} : { audience: { internalAccess: 'reader' } }),
      files: [
        { path: 'index.html', content: page1(pier('North')) },
        { path: 'log.txt', content: `Entry ${expectedRevision}` },
      ],
    })
  await publish(0)
  await open(page, slug)
  await comment(page, slug, ferry, 'Reader')
  for (let revision = 1; revision < 20; revision++) await publish(revision)
  await open(page, slug)
  expect(await settled(page, slug)).toEqual({ orphans: [], painted: [ferry] })
  await publish(20)
  await open(page, slug)
  await kept(slug)
})

test('a reader returns from the catalogue to a passage on a page and on another slide', async ({
  page,
  forge,
}, info) => {
  const mobile = info.project.name === 'mobile'
  for (const how of ['keyboard', 'pointer'] as const)
    for (const kind of ['page', 'forgedeck'] as const) {
      const slug = `${kind}-${how}`
      const deck = kind === 'forgedeck'
      const phrase = deck ? 'more anemones than last' : exact
      await forge.publish(
        slug,
        deck
          ? await readFile('examples/decks/forgedeck.html', 'utf8')
          : page1('<div style="height:3000px"></div>', pier('North')),
        0,
      )
      const activate = async (target: ReturnType<Page['locator']>) => {
        if (how === 'pointer') return mobile ? target.tap() : target.click()
        await target.focus()
        await page.keyboard.press('Enter')
      }
      await page.goto(`${manage}/`)
      await activate(page.locator(`a[href$="/view/${slug}"]`).first())
      await page.waitForURL(`**/view/${slug}*`)
      await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
      await comment(page, slug, phrase, 'Come back here')
      await page.reload()
      await expect(page.locator('#forge-room-status')).toHaveAttribute('data-state', 'ready')
      expect(await settled(page, slug)).toMatchObject({ orphans: [] })
      await activate(page.locator('.forge-thread [data-action="show"]'))
      await expect
        .poll(() =>
          shown(page, slug).evaluate(() => {
            const [range] = [...(CSS.highlights.get('forge-guest') ?? [])] as Range[]
            const box = range.getBoundingClientRect()
            return [range.toString(), box.height > 0 && box.top >= 0 && box.bottom <= innerHeight]
          }),
        )
        .toEqual([phrase, true])
    }
})
