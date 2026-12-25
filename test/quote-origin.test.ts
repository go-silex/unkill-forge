import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import type { StoredCommentTarget } from '../src/core/comment-input'
import { attributesOf, quotedText, quoteOrigin } from '../src/core/quote-origin'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db, BLOBS: blobs } = env as typeof env & Pick<Env, 'DB' | 'BLOBS'>

const quote = (exact: string, more: Partial<StoredCommentTarget['quote']> = {}, element?: string) =>
  ({
    quote: { type: 'TextQuoteSelector', exact, ...more },
    ...(element === undefined ? {} : { element: { type: 'CssSelector', value: element } }),
  }) as StoredCommentTarget

function origin(html: string, target: StoredCommentTarget) {
  const document = quotedText(html)
  return document && quoteOrigin(document, target)
}

const P = '<p>The gauge held.</p>'
type Case = [string, string, StoredCommentTarget, unknown]
const cases: Case[] = [
  ['one passage', `<h1>Log</h1>${P}`, quote('gauge held'), 'unique'],
  [
    'one passage for its context',
    `<p>North gauge held.</p><p>South gauge held.</p>`,
    quote('gauge held', { prefix: 'South ' }),
    'unique',
  ],
  ['an absent passage', P, quote('gauge fell'), null],
  [
    'text split by inline markup and entities',
    '<p>Caf&eacute;&nbsp;<b>de</b>\n la&#32;gare</p>',
    quote('Café de la gare'),
    'unique',
  ],
  ['an unknown reference', '<p>One &nosuch; gauge held</p>', quote('gauge held'), null],
  [
    'text the page never shows',
    `<head><title>gauge held</title></head><body><script>"gauge held"</script><template>${P}</template>${P}</body>`,
    quote('gauge held'),
    'unique',
  ],
  [
    'a copy in another section',
    `<section>${P}</section><section>${P}</section>`,
    quote('gauge held', {}, 'body > section:nth-of-type(1) > p:nth-of-type(1)'),
    null,
  ],
  [
    'a copy in another named section',
    `<main><section id="n">${P}</section><section id="s">${P}</section></main>`,
    quote('gauge held', {}, '#n > p:nth-of-type(1)'),
    { slide: false, id: true },
  ],
  [
    'a copy outside an element named alone',
    `<section id="n">${P}</section><section id="s">${P}</section>`,
    quote('gauge held', {}, '#n'),
    { slide: false, id: true },
  ],
  [
    'a copy in the same named section',
    `<section id="n">${P}${P}</section>`,
    quote('gauge held', {}, '#n > p:nth-of-type(2)'),
    null,
  ],
  ...(
    [
      ['a marked slide', 'section data-forge-slide=" n&amp;1 "', { key: 'n&1' }],
      ['a slide a deck script keys', 'section class="slide" data-key="n&amp;1"', { key: 'n&1' }],
      ['a slide by position', 'section class="wide slide"', { index: 1 }],
    ] as const
  ).flatMap(([name, tag, slide]): Case[] => {
    const deck = (copies: number) =>
      `<main><${tag}>${P.repeat(copies)}</section><section class="slide" data-key="s">${P}</section></main>`
    const target = { ...quote('gauge held'), slide }
    return [
      [`a copy outside ${name}`, deck(1), target, { slide: true, id: false }],
      [`a copy on ${name}`, deck(2), target, null],
    ]
  }),
  [
    'a copy outside a Reveal.js slide of a stack',
    `<div class="reveal"><div class="slides"><section><section>${P}</section><section>${P}</section></section></div></div>`,
    { ...quote('gauge held'), slide: { index: 2 } },
    { slide: true, id: false },
  ],
  [
    'the line feed a browser drops after a start tag',
    '<div>Log:<pre>Daily gauge held</pre></div><div>Log:<pre>\nDaily gauge held</pre></div>',
    quote('gauge held', { prefix: 'Log:Daily ' }),
    null,
  ],
  [
    'copies in markup whose nesting the source leaves open',
    '<ul><li>gauge held<li>gauge held</ul>',
    quote('gauge held'),
    null,
  ],
  ['a document past the element limit', `${'<i>a</i>'.repeat(300_001)}${P}`, quote('gauge held'), null],
  ['copies past the comparison limit', `<p>${'a '.repeat(10_001)}</p>`, quote('a'), null],
]
it.each(cases)('describes %s', (_name, html, target, expected) => {
  expect(origin(html, target)).toEqual(expected)
})

// HTMLRewriter is the platform's own parser: same shown text and same elements on well-formed markup.
it('reads markup as the platform parser does', async () => {
  const html = `<!doctype html><html><head><title>No &nosuch; text</title><style>a > b {}</style></head>
    <body id="top"><!-- <p>not shown</p> --><!--><h1 title="a > b" data-x='<i>'>A&nbsp;&amp; B</h1>
    <p data-id="no" title="id=no" id=yes>1 < 2 <b>bold</b><br/>line</p><svg><title>Chart</title><path d="M0"/><g></g></svg>
    <textarea>a <b> &lt;</textarea><script>if (a < b) "</p>"</script><noscript><p>none</p></noscript>
    <div class=x/><p>inside</p></div><template><p>stamped</p></template><P ID='caps'>end</P></body></html>`
  const document = quotedText(html)
  expect(document).toMatchObject({
    text: 'A & B 1 < 2 boldlineChart a <b> < insideend',
    nested: true,
  })
  const expected: string[] = []
  const stack: string[] = []
  await new HTMLRewriter()
    .on('body *', {
      element(element) {
        const name = `${element.tagName}#${element.getAttribute('id') ?? ''}`
        try {
          element.onEndTag(() => void stack.pop())
          stack.push(name)
        } catch {
          // Void.
        }
      },
      text({ text }) {
        const top = stack.at(-1) ?? ''
        if (
          text.trim() &&
          !stack.some((item) => /^(?:script|noscript|template)#/.test(item)) &&
          expected.at(-1) !== top
        )
          expected.push(top)
      },
    })
    .transform(new Response(html))
    .text()
  expect(
    document?.nodes
      .map((node) => `${node.tag}#${attributesOf(node).get('id') ?? ''}`)
      .filter((name, at, all) => name !== all[at - 1]),
  ).toEqual(expected)
})

it('gives readers the proof of visible quotes only, without the earlier text, and none once it is gone', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const guest = await addMember(fixture, 'origin-guest')
  const group = await createGroup(fixture.owner, 'origin-partners', 'Partners')
  await groupChange(fixture.owner, group, 'add-member', { memberId: guest.id })
  const slug = 'quote-origins'
  const publish = (revision: number, index: string, image: string) =>
    owner('publish', {
      slug,
      mode: 'replace',
      expectedRevision: revision,
      files: [
        { path: 'index.html', content: index },
        { path: 'kept.html', content: P },
        { path: 'note.txt', content: image },
      ],
      ...(revision
        ? {}
        : {
            audience: { internalAccess: 'reader', groups: [{ group: 'origin-partners', access: 'reader' }] },
          }),
    })
  const first = `<section>${P}</section><section>${P}</section><p>Withdrawn figure. Ferry at nine.</p>`
  await publish(0, first, 'one')
  const add = async (exact: string, path: string | undefined, scope: string) =>
    (
      (await owner('add_comment', { slug, body: exact, scope, target: { type: 'quote', exact, path } })) as {
        id: string
      }
    ).id
  const copies = await add('gauge held', undefined, 'shared')
  const single = await add('Ferry at nine', 'index.html', 'internal')
  const same = await add('gauge held', 'kept.html', 'shared')
  const list = async (browser: typeof fixture.owner) => {
    const response = await browser.request(`/view/${slug}/comments`)
    const text = await response.text()
    expect([response.status, text.includes('Withdrawn')]).toEqual([200, false])
    return JSON.parse(text) as { revision: number; origins: Record<string, unknown> }
  }
  expect(await list(fixture.owner)).toMatchObject({ revision: 1, origins: {} })
  await publish(1, `<section>${P}</section>`, 'two')
  expect(await list(fixture.owner)).toMatchObject({ revision: 2 })
  expect((await list(fixture.owner)).origins).toEqual({
    [single]: 'unique',
    [same]: 'same',
  })
  expect((await list(guest.browser)).origins).toEqual({ [same]: 'same' })

  // The same bytes under another media type or charset are not the same document.
  const serve = (revision: number, type: string) =>
    db
      .prepare(
        "UPDATE files SET content_type = ? WHERE path = 'kept.html' AND revision = ? AND artefact_id = (SELECT id FROM artefacts WHERE slug = ?)",
      )
      .bind(type, revision, slug)
      .run()
  await serve(2, 'text/html; charset=windows-1252')
  expect((await list(guest.browser)).origins).toEqual({ [same]: 'unique' })
  await serve(1, 'text/html; charset=iso-8859-1')
  expect((await list(guest.browser)).origins).toEqual({})
  for (const revision of [1, 2]) await serve(revision, 'text/html; charset=utf-8')

  // A lost source leaves the list readable; a pruned revision leaves no proof at all.
  const { results } = await db
    .prepare(
      "SELECT f.sha256 FROM files f JOIN artefacts a ON a.id = f.artefact_id WHERE a.slug = ? AND f.revision = 1 AND f.path = 'index.html'",
    )
    .bind(slug)
    .all<{ sha256: string }>()
  await blobs.delete(`blobs/${results[0].sha256}`)
  expect((await list(fixture.owner)).origins).toEqual({ [same]: 'same' })
  await db
    .prepare(
      'DELETE FROM revisions WHERE number = 1 AND artefact_id = (SELECT id FROM artefacts WHERE slug = ?)',
    )
    .bind(slug)
    .run()
  expect((await list(fixture.owner)).origins).toEqual({})
})
