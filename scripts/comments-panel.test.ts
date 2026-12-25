import { expect, test } from 'bun:test'
import * as model from '../src/reading-room/browser/panel-model.ts'
import { startPanel } from '../src/reading-room/browser/panel-runtime.ts'
import * as wire from '../src/reading-room/browser/panel-wire.ts'
import inlineScripts from '../src/reading-room/generated/inline-scripts.json'

type Target = Record<string, unknown> | null
type Thread = { id: string; status: string; target: Target; deleted?: true; author?: { id: string } }
type Result = { handle: string; state: string; index?: number }
type Place = { kind: string; index?: number; path?: string }
type Viewer = { id: string; affiliation: string; access: string } | null
const panel = { ...wire, ...model } as unknown as {
  fromGuest(
    event: { data: unknown; source: unknown; origin: string },
    origin: string,
    source: unknown,
  ): boolean
  slideMessage(message: Record<string, unknown>): boolean
  anchoredResults(message: Record<string, unknown>): Result[] | null
  selectionInput(target: unknown): Record<string, unknown> | null
  placementOf(thread: Thread, result: Result | undefined, missing: Set<string>): Place
  arrange(
    threads: Thread[],
    places: Map<string, Place>,
    filter: { where: string; status: string },
    current: { index: number } | null,
  ): {
    listed: Thread[]
    orphaned: Thread[]
    here: number
    all: number
    counts: { open: number; resolved: number }
  }
  may(viewer: Viewer, action: string, comment: Partial<Thread>): boolean
  replyId(thread: { id: string; deleted?: true; replies: { id: string }[] }): string | null
  slideTarget(doc: { path: string }, current: { index: number; key?: string }): Record<string, unknown>
}

const readOrigin = 'https://read.forge.example'
const guestSelection = {
  path: 'index.html',
  quote: { type: 'TextQuoteSelector', exact: 'Unique passage', prefix: 'Beta ', suffix: ' here' },
  slide: { index: 3, key: 'kept' },
  element: { type: 'CssSelector', value: '#kept > p:nth-of-type(1)' },
}

// test/room-comments.test.ts posts this input and gets the guest's stored form back.
test('a guest selection becomes add_comment input with every target layer', () => {
  const input = panel.selectionInput(guestSelection)
  expect(input).toEqual({
    type: 'quote',
    exact: 'Unique passage',
    prefix: 'Beta ',
    suffix: ' here',
    path: 'index.html',
    slide: { key: 'kept', index: 3 },
    element: '#kept > p:nth-of-type(1)',
  })
  expect(panel.slideTarget({ path: 'index.html' }, { index: 2, key: 'intro' })).toEqual({
    type: 'slide',
    index: 2,
    key: 'intro',
    path: 'index.html',
  })
  for (const target of [
    null,
    { ...guestSelection, quote: { exact: 'x'.repeat(1001) } },
    { ...guestSelection, quote: { exact: 'ok', prefix: 'p'.repeat(65) } },
    { ...guestSelection, slide: {} },
    { ...guestSelection, slide: { index: 0 } },
    { ...guestSelection, element: { type: 'XPathSelector', value: '/p' } },
    { ...guestSelection, path: '' },
  ]) {
    expect(panel.selectionInput(target)).toBeNull()
  }
})

test('guest messages count only from the guest frame at the read origin and within bounds', () => {
  const source = {}
  const data = { forge: 1, type: 'slide', index: 2, key: 'intro' }
  expect(panel.fromGuest({ data, source, origin: readOrigin }, readOrigin, source)).toBe(true)
  expect(panel.fromGuest({ data, source: {}, origin: readOrigin }, readOrigin, source)).toBe(false)
  expect(panel.fromGuest({ data, source, origin: 'https://other.example' }, readOrigin, source)).toBe(false)
  expect(
    panel.fromGuest({ data: { ...data, forge: 2 }, source, origin: readOrigin }, readOrigin, source),
  ).toBe(false)
  expect(panel.slideMessage(data)).toBe(true)
  expect(panel.slideMessage({ ...data, index: 1001 })).toBe(false)
  expect(panel.slideMessage({ ...data, key: '' })).toBe(false)
  const results = [{ handle: 'h1', state: 'anchored', index: 3 }]
  expect(panel.anchoredResults({ type: 'anchored', results })).toEqual(results)
  expect(panel.anchoredResults({ type: 'anchored', results: [{ handle: 'h1', state: 'stale' }] })).toBeNull()
  const many = Array.from({ length: 2001 }, (_, at) => ({ handle: `h${at}`, state: 'orphaned' }))
  expect(panel.anchoredResults({ type: 'anchored', results: many })).toBeNull()
})

test('a quote keeps the answer for the shown revision when the head moves on', () => {
  const page = (revision: number, origins: model.Page['origins']) =>
    ({ revision, origins, threads: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }) as unknown as model.Page
  const first = new Map<string, model.KnownOrigin>()
  model.keepOrigins(first, page(2, { a: 'same', b: 'unique' }), new Map(), 2)
  const posted = { revision: 1 }
  const on = (known: Map<string, model.KnownOrigin>, id: string, shown: number) =>
    model.originOn(shown, posted, known.get(id))
  expect(['a', 'b', 'c'].map((id) => on(first, id, 2))).toEqual(['same', 'unique', 'unknown'])
  expect(model.originOn(1, posted, first.get('c'))).toBeUndefined()

  // Revision 3 is published while revision 2 is still shown.
  const later = new Map<string, model.KnownOrigin>()
  model.keepOrigins(later, page(3, {}), first, 2)
  expect(['a', 'b'].map((id) => on(later, id, 2))).toEqual(['same', 'unique'])
  // Without an earlier answer, 'same' as another revision proves nothing about the shown one.
  const late = new Map<string, model.KnownOrigin>()
  model.keepOrigins(late, page(3, { a: 'same', b: 'unique' }), new Map(), 2)
  expect(['a', 'b'].map((id) => on(late, id, 2))).toEqual(['unknown', 'unique'])
})

test('a thread shows where the guest re-anchored it, never at its stored position, and lost targets are orphaned', () => {
  const missing = new Set(['appendix.html'])
  const keyed: Thread = { id: 'a', status: 'open', target: { slide: { key: 'kept', index: 2 } } }
  const quoted: Thread = { id: 'b', status: 'open', target: { quote: { exact: 'Unique passage' } } }
  const gone: Thread = { id: 'c', status: 'open', target: { slide: { key: 'removed', index: 3 } } }
  const lostDocument: Thread = {
    id: 'd',
    status: 'open',
    target: { path: 'appendix.html', quote: { exact: 'x' } },
  }
  const otherDocument: Thread = {
    id: 'e',
    status: 'resolved',
    target: { path: 'notes.html', slide: { index: 1 } },
  }
  const whole: Thread = { id: 'f', status: 'open', target: {} }
  expect(panel.placementOf(keyed, undefined, missing)).toEqual({ kind: 'pending' })
  expect(panel.placementOf(keyed, { handle: 'h1', state: 'anchored', index: 3 }, missing)).toEqual({
    kind: 'slide',
    index: 3,
  })
  expect(panel.placementOf(quoted, { handle: 'h2', state: 'anchored' }, missing)).toEqual({ kind: 'passage' })
  expect(panel.placementOf(gone, { handle: 'h3', state: 'orphaned' }, missing)).toEqual({ kind: 'orphaned' })
  expect(panel.placementOf(lostDocument, undefined, missing)).toEqual({ kind: 'orphaned' })
  expect(panel.placementOf(lostDocument, { handle: 'h4', state: 'elsewhere' }, missing)).toEqual({
    kind: 'orphaned',
  })
  expect(panel.placementOf(otherDocument, { handle: 'h5', state: 'elsewhere' }, missing)).toEqual({
    kind: 'elsewhere',
    path: 'notes.html',
  })
  expect(panel.placementOf(whole, { handle: 'h6', state: 'elsewhere' }, missing)).toEqual({
    kind: 'artefact',
  })

  const resolvedSlide: Thread = { id: 'g', status: 'resolved', target: { slide: { index: 3 } } }
  const resolvedOrphan: Thread = { id: 'h', status: 'resolved', target: { slide: { index: 9 } } }
  const threads = [keyed, quoted, gone, lostDocument, otherDocument, whole, resolvedSlide, resolvedOrphan]
  const places = new Map<string, Place>([
    ['a', { kind: 'slide', index: 3 }],
    ['b', { kind: 'slide', index: 2 }],
    ['c', { kind: 'orphaned' }],
    ['d', { kind: 'orphaned' }],
    ['e', { kind: 'elsewhere', path: 'notes.html' }],
    ['f', { kind: 'artefact' }],
    ['g', { kind: 'slide', index: 3 }],
    ['h', { kind: 'orphaned' }],
  ])
  const ids = (list: Thread[]) => list.map(({ id }) => id)
  const onSlide = panel.arrange(threads, places, { where: 'slide', status: 'open' }, { index: 3 })
  expect([ids(onSlide.listed), ids(onSlide.orphaned), onSlide.here, onSlide.all, onSlide.counts]).toEqual([
    ['a'],
    [],
    2,
    8,
    { open: 1, resolved: 1 },
  ])
  const resolvedHere = panel.arrange(threads, places, { where: 'slide', status: 'resolved' }, { index: 3 })
  expect([ids(resolvedHere.listed), resolvedHere.here, resolvedHere.all, resolvedHere.counts]).toEqual([
    ['g'],
    2,
    8,
    { open: 1, resolved: 1 },
  ])
  const all = panel.arrange(threads, places, { where: 'all', status: 'open' }, { index: 3 })
  expect([ids(all.listed), ids(all.orphaned), all.counts]).toEqual([
    ['a', 'b', 'f'],
    ['c', 'd'],
    { open: 5, resolved: 3 },
  ])
  const resolved = panel.arrange(threads, places, { where: 'all', status: 'resolved' }, null)
  expect([ids(resolved.listed), ids(resolved.orphaned), resolved.counts, resolved.all]).toEqual([
    ['e', 'g'],
    ['h'],
    { open: 5, resolved: 3 },
    8,
  ])
  expect(panel.arrange(threads, places, { where: 'slide', status: 'open' }, null).listed).toEqual([])
})

test('controls mirror the comment rules for authors, editors and managers', () => {
  const comment = { id: 'c', status: 'open', target: null, author: { id: 'author' } }
  const viewer = (id: string, access: string) => ({ id, affiliation: 'internal', access })
  const table = [
    [viewer('author', 'reader'), [true, true, true]],
    [viewer('other', 'reader'), [false, false, false]],
    [viewer('other', 'editor'), [false, true, false]],
    [viewer('other', 'manager'), [false, true, true]],
  ] as const
  for (const [who, expected] of table) {
    expect(['edit', 'status', 'delete'].map((action) => panel.may(who, action, comment))).toEqual([
      ...expected,
    ])
  }
  expect(panel.may(null, 'edit', comment)).toBe(false)
  expect(panel.may(viewer('author', 'manager'), 'delete', { ...comment, deleted: true })).toBe(false)
  expect(panel.replyId({ id: 'root', replies: [] })).toBe('root')
  expect(panel.replyId({ id: 'root', deleted: true, replies: [{ id: 'r1' }, { id: 'r2' }] })).toBe('r2')
})

test('guest readiness before comments load cannot change the first internal audience', async () => {
  const listeners: Record<string, (event: unknown) => void> = {}
  const frameWindow = { postMessage() {} }
  const frame = { src: readOrigin, contentWindow: frameWindow }
  const choices: Record<string, { checked?: boolean }> = {
    'forge-comments-where:slide': {},
    'forge-comments-where:all': { checked: true },
    'forge-comments-status:open': { checked: true },
  }
  const targetOptions: Record<string, { disabled: boolean }> = {
    artefact: { disabled: false },
    slide: { disabled: true },
    selection: { disabled: true },
  }
  const target = {
    value: 'artefact',
    querySelector: (selector: string) => targetOptions[selector.match(/value="([^"]+)"/)?.[1] ?? ''],
    get selectedOptions() {
      return [targetOptions[this.value]]
    },
  }
  const scope = { value: 'internal', querySelector: () => ({}) }
  const enabled = Promise.withResolvers<void>()
  const button = {
    value: true,
    get disabled() {
      return this.value
    },
    set disabled(value: boolean) {
      this.value = value
      if (!value) enabled.resolve()
    },
  }
  const form = {
    elements: { 'forge-comment-target': target, 'forge-comment-scope': scope, body: { value: 'Hello' } },
    querySelector: () => button,
  }
  const node = () => ({ hidden: false, textContent: '', children: [], replaceChildren() {} })
  const nodes: Record<string, unknown> = {
    '.forge-comments__threads': node(),
    '.forge-comments__empty': node(),
    '.forge-comments__orphans': node(),
    '.forge-comments__orphans ol': node(),
    '.forge-comments__error': node(),
    '.forge-comments__status': node(),
    '.forge-comments__composer': form,
    '[data-selection]': node(),
    '[data-filter="where"]': node(),
  }
  const root = {
    dataset: {
      labels: JSON.stringify({ loading: 'Loading', slide: 'Slide {n}', errors: {} }),
      endpoint: '/comments',
    },
    querySelector(selector: string) {
      if (nodes[selector]) return nodes[selector]
      const radio = selector.match(/input\[name="([^"]+)"\](?::checked|\[value="([^"]+)"\])/)
      if (radio) return choices[`${radio[1]}:${radio[2] || (radio[1].endsWith('where') ? 'all' : 'open')}`]
      if (selector.startsWith('[data-count=')) return node()
      throw new Error(`Unexpected selector: ${selector}`)
    },
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners[type] = handler
    },
    setAttribute() {},
    removeAttribute() {},
  }
  const document = {
    getElementById: (id: string) => (id === 'forge-comments-panel' ? root : frame),
    querySelectorAll: () => [],
  }
  const window = {
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners[type] = handler
    },
  }
  const get = Promise.withResolvers<{ ok: boolean; json: () => Promise<unknown> }>()
  let posted: unknown
  const fetch = (_url: string, init: { method: string; body: string }) => {
    if (init.method === 'GET') return get.promise
    posted = JSON.parse(init.body)
    return Promise.withResolvers<never>().promise
  }
  if (typeof Bun === 'undefined') {
    startPanel(
      document as unknown as Document,
      window as unknown as Window,
      fetch as unknown as typeof globalThis.fetch,
    )
  } else new Function('document', 'window', 'fetch', inlineScripts.panel.code)(document, window, fetch)
  listeners.message({
    source: frameWindow,
    origin: readOrigin,
    data: {
      forge: 1,
      type: 'ready',
      path: 'index.html',
      revision: 1,
      drivable: false,
      keyed: false,
      slides: [],
      anchors: [],
    },
  })
  expect(button.disabled).toBe(true)
  get.resolve({
    ok: true,
    json: async () => ({
      viewer: { id: 'member', affiliation: 'internal', access: 'reader' },
      threads: [],
      missingPaths: [],
    }),
  })
  await enabled.promise
  expect(button.disabled).toBe(false)
  listeners.submit({ preventDefault() {}, target: form })
  expect(posted).toMatchObject({ action: 'add', body: 'Hello', scope: 'internal' })
})
