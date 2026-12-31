import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import type { StoredCommentTarget } from '../src/core/comment-input'
import { namesOnePassage, quotedText } from '../src/core/quote-origin'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db, BLOBS: blobs } = env as typeof env & Pick<Env, 'DB' | 'BLOBS'>

const quote = (exact: string, more: Partial<StoredCommentTarget['quote']> = {}) =>
  ({ quote: { type: 'TextQuoteSelector', exact, ...more } }) as StoredCommentTarget

function unique(html: string, target: StoredCommentTarget) {
  return namesOnePassage(quotedText(html), target)
}

const P = '<p>The gauge held.</p>'
const cases: [string, string, StoredCommentTarget, boolean][] = [
  ['one passage', `<h1>Log</h1>${P}`, quote('gauge held'), true],
  [
    'one passage for its context',
    '<p>North gauge held.</p><p>South gauge held.</p>',
    quote('gauge held', { prefix: 'South ' }),
    true,
  ],
  ['an absent passage', P, quote('gauge fell'), false],
  [
    'an absent context',
    '<p>North gauge held.</p><p>South gauge held.</p>',
    quote('gauge held', { prefix: 'East ' }),
    false,
  ],
  [
    'text split by inline markup and entities',
    '<p>Caf&eacute;&nbsp;<b>de</b>\n la&#32;gare</p>',
    quote('Café de la gare'),
    true,
  ],
  ['text beside a rare reference', '<p>&hearts; One gauge held</p>', quote('gauge held'), true],
  [
    'text the page never shows',
    `<head><title>gauge held</title></head><body><script>"gauge held"</script><template>${P}</template>${P}</body>`,
    quote('gauge held'),
    true,
  ],
  [
    'copies an ID and a slide key would name',
    `<section id="n" data-forge-slide="n">${P}</section><section id="s" data-forge-slide="s">${P}</section>`,
    { ...quote('gauge held'), element: { type: 'CssSelector', value: '#n' }, slide: { key: 'n', index: 1 } },
    false,
  ],
  [
    'copies apart from a line feed a browser drops',
    '<div>Log:<pre>Daily gauge held</pre></div><div>Log:<pre>\nDaily gauge held</pre></div>',
    quote('gauge held', { prefix: 'Log:Daily ' }),
    false,
  ],
  ['copies in items left open', '<ul><li>gauge held<li>gauge held</ul>', quote('gauge held'), false],
  ['copies past the comparison limit', `<p>${'a '.repeat(10_001)}</p>`, quote('a', { prefix: 'b' }), false],
]
it.each(cases)('tells whether a quote names %s', (_name, html, target, expected) => {
  expect(unique(html, target)).toBe(expected)
})

it('reads the text a browser shows', () => {
  const html = `<!doctype html><html><head><title>No &nosuch; text</title><style>a > b {}</style></head>
    <body id="top"><!-- <p>not shown</p> --><!--><h1 title="a > b" data-x='<i>'>A&nbsp;&amp; B</h1>
    <p data-id="no" title="id=no" id=yes>1 < 2 <b>bold</b><br/>line</p><svg><style>i{}</style><title>Chart</title><path d="M0"/><g></g></svg>
    <textarea>a <b> &lt;</textarea><script>if (a < b) "</p>"</script><noscript><p>none</p></noscript>
    <div class=x/><p>inside</p></div><template><p>stamped</p></template><P ID='caps'>end</P></body></html>`
  expect(quotedText(html)).toBe('A & B 1 < 2 boldlinei{}Chart a <b> < insideend')
})

// The expected texts are what Chromium shows.
it.each([
  [
    'an inert template in a drawing',
    'gauge<svg><foreignObject><template>x</template></foreignObject></svg> held.',
    'gauge held.',
  ],
  [
    'a style inside HTML in a drawing',
    'gauge<svg><foreignObject><style>x</style></foreignObject></svg> held.',
    'gauge held.',
  ],
  ['an HTML element that ends a drawing', 'gauge<svg><p></p><style>x</style></svg> held.', 'gauge held.'],
  ['a drawing closed out of order', '<div>gauge<svg><g></div><style>x</style></svg> held.', 'gauge held.'],
  ['character data in a drawing', '<svg><text>gauge <![CDATA[held]]></text></svg>', 'gauge held'],
  ['a slash inside an unquoted value', '<svg a=b/><text>gauge <![CDATA[held]]></text></svg>', 'gauge held'],
  ['text moved out of a table', '<table><tr><td>gauge </td></tr>held</table>', 'heldgauge'],
  [
    'a field moved out of a table',
    '<table><tr><td>gauge </td></tr><textarea>held</textarea></table>',
    'heldgauge',
  ],
  ['a title after the head', 'gauge<title> held.</title>', 'gauge held.'],
  ['a stray quote in a tag', '<p a=="x>gauge">held</p>', 'gauge">held'],
  ['a quote in an end tag', 'gauge</p title=">"> held.', 'gauge held.'],
  ['a script nested in a script comment', '<script><!-- <script>x</script>gauge held--></script>', ''],
  ['a line feed written as a reference', 'gauge<pre>&#10;held</pre>', 'gaugeheld'],
])('reads %s as a browser does', (_name, html, text) => {
  expect(quotedText(`<!doctype html><body>${html}`)).toBe(text)
})

it.each([
  ['a select holding more than options', '<select><option>One<b>gauge held</b></select>'],
  ['character data in a drawing title', '<svg><title><![CDATA[gauge held]]></title></svg>'],
  ['a frameset', '<frameset><noframes>gauge held</noframes></frameset>'],
  ['a drawing element outside a drawing', '<foreignObject>gauge held</foreignObject>'],
  ['too much markup', '<br>'.repeat(50_001)],
  ['markup nested too deeply', '<div>'.repeat(600)],
])('does not read %s', (_name, html) => {
  expect(() => quotedText(`<!doctype html>${html}`)).toThrow(RangeError)
})

it('reads ordinary drawings, tables and forms', () => {
  const html = `<!doctype html><title>Flow</title>
    <svg viewBox="0 0 9 9"><style>.n{fill:red}</style><title>Crew</title><g class="n"><rect width="9"/>
      <foreignObject width="9" height="9"><div xmlns="http://www.w3.org/1999/xhtml"><p>Start<br/>here</div></foreignObject>
      <text>End</text></g></svg>
    <table><tr><th>Pier</th> <td>gauge held.</td></tr></table>
    <select><option>One<option>Two</select><input value="x>y">`
  expect(quotedText(html)).toBe('.n{fill:red}Crew Starthere End Pier gauge held. OneTwo')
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
  const _copies = await add('gauge held', undefined, 'shared')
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
