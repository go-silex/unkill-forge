import { expect, test } from 'bun:test'
import { presenterScript } from '../src/reading-room/presenter-script'

const origin = 'https://read.example.test'
type Message = Record<string, unknown>

class Element {
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  hidden = false
  parentElement = { style: {} as Record<string, string>, clientWidth: 640 }
  listeners: Record<string, (event: unknown) => void> = {}
  private content = ''
  get textContent() {
    return this.content
  }
  set textContent(value: string) {
    this.content = value
  }
  get innerHTML() {
    return this.content
  }
  set innerHTML(value: string) {
    this.content = value
  }
  addEventListener(type: string, handler: (event: unknown) => void) {
    this.listeners[type] = handler
  }
}

class Frame extends Element {
  src = `${origin}/_forge/guest/deck/`
  sent: Message[] = []
  contentWindow = { postMessage: (message: Message) => this.sent.push({ ...message }) }
}

function mountConsole(count = 2) {
  const elements = new Map<string, Element>()
  const element = (id: string) => {
    let node = elements.get(id)
    if (!node) {
      node = new Element()
      elements.set(id, node)
    }
    return node
  }
  const current = new Frame()
  const next = new Frame()
  elements.set('forge-room-guest', current)
  elements.set('forge-presenter-next', next)
  element('forge-presenter').dataset = {
    notes: '/notes',
    slide: 'Slide {index} of {total}',
    section: 'Section {index} of {total}',
    unknown: 'Unknown',
    noSlideNotes: 'No slide notes',
    noGlobalNotes: 'No global notes',
    loading: 'Loading',
    unavailable: 'Unavailable',
    mismatch: 'Mismatch',
    revisionMismatch: 'Revision {preview} / {audience}',
    linked: 'Connected',
    lost: 'Lost',
  }
  const listeners: Record<string, (event: unknown) => void> = {}
  let channel!: Channel
  class Channel {
    onmessage: (event: { data: Message }) => void = () => {}
    constructor() {
      channel = this
    }
    postMessage(_message: Message) {}
  }
  const document = {
    documentElement: { lang: 'en' },
    visibilityState: 'visible',
    getElementById: element,
    addEventListener: () => {},
  }
  const fetchNotes = (url: string) => {
    const revision = Number(new URL(url, 'https://manage.example.test').searchParams.get('revision'))
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          global: `Global ${revision}`,
          slides: Array.from({ length: count }, (_, i) => ({
            key: i + 1,
            html: `Note ${revision}.${i + 1}`,
          })),
        }),
    })
  }
  const run = new Function(
    'document',
    'window',
    'addEventListener',
    'BroadcastChannel',
    'ResizeObserver',
    'fetch',
    'setInterval',
    'setTimeout',
    presenterScript,
  )
  run(
    document,
    {},
    (type: string, handler: (event: unknown) => void) => {
      listeners[type] = handler
    },
    Channel,
    class {
      observe() {}
    },
    fetchNotes,
    () => 0,
    () => 1,
  )
  const ready = (frame: Frame, revision: number) => {
    listeners.message({
      origin,
      source: frame.contentWindow,
      data: {
        forge: 1,
        type: 'ready',
        path: 'index.html',
        revision,
        drivable: true,
        keyed: false,
        slides: Array.from({ length: count }, (_, i) => ({
          index: i + 1,
          title: `Title ${revision}.${i + 1}`,
        })),
        anchors: [],
      },
    })
  }
  const slide = (index: number) =>
    listeners.message({ origin, source: current.contentWindow, data: { forge: 1, type: 'slide', index } })
  const audience = (message: Message) =>
    channel.onmessage({ data: { forge: 1, role: 'audience', ...message } })
  const acknowledge = (request: Message) =>
    listeners.message({
      origin,
      source: next.contentWindow,
      data: {
        forge: 1,
        type: 'preview',
        token: request.preview,
        revision: request.revision,
        index: request.index,
      },
    })
  const lastPreview = () => {
    const request = next.sent.at(-1)
    if (!request?.preview) throw new Error('Expected a preview request')
    return request
  }
  return { element, current, next, ready, slide, audience, acknowledge, lastPreview }
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
const position = (revision: number) => ({
  type: 'position',
  index: 1,
  revision,
  viewport: { width: 1280, height: 720 },
})

test('closing the audience on a single slide restores its local title and notes without movement', async () => {
  const c = mountConsole(1)
  c.ready(c.current, 1)
  c.slide(1)
  await flush()
  c.audience({ type: 'hello' })
  c.audience(position(1))
  expect(c.element('forge-presenter-position').textContent).toContain('Title 1.1')
  expect(c.element('forge-presenter-slide-notes').innerHTML).toBe('Note 1.1')
  const commands = c.current.sent.length
  c.audience({ type: 'bye' })
  expect(c.current.sent).toHaveLength(commands)
  expect(c.element('forge-presenter-position').textContent).toContain('Title 1.1')
  expect(c.element('forge-presenter-slide-notes').innerHTML).toBe('Note 1.1')
})

for (const leading of ['current', 'next'] as const) {
  test(`audience closure across revision refresh (${leading} ready first) never reveals old notes or preview`, async () => {
    const c = mountConsole()
    c.ready(c.current, 1)
    c.ready(c.next, 1)
    c.slide(1)
    await flush()
    c.audience({ type: 'hello' })
    c.audience(position(1))
    const old = c.lastPreview()
    c.acknowledge(old)
    expect(c.next.style.opacity).toBe('')
    c.ready(c[leading], 2)
    expect(c.next.style.opacity).toBe('0')
    expect(c.element('forge-presenter-slide-notes').innerHTML).not.toBe('Note 1.1')
    c.audience({ type: 'bye' })
    c.acknowledge(old)
    expect(c.next.style.opacity).toBe('0')
    expect(c.element('forge-presenter-slide-notes').innerHTML).not.toBe('Note 1.1')
    c.ready(c[leading === 'current' ? 'next' : 'current'], 2)
    c.slide(1)
    await flush()
    expect(c.element('forge-presenter-slide-notes').innerHTML).toBe('Note 2.1')
    expect(c.element('forge-presenter-position').textContent).toContain('Title 2.1')
    const fresh = c.lastPreview()
    expect(fresh.revision).toBe(2)
    c.acknowledge(old)
    expect(c.next.style.opacity).toBe('0')
    c.acknowledge(fresh)
    expect(c.next.style.opacity).toBe('')
  })
}

test('opening the audience during a revision refresh cannot restore old slide notes or preview', async () => {
  const c = mountConsole()
  c.ready(c.current, 1)
  c.ready(c.next, 1)
  c.slide(1)
  await flush()
  const old = c.lastPreview()
  c.ready(c.next, 2)
  c.audience({ type: 'hello' })
  c.audience(position(1))
  c.acknowledge(old)
  expect(c.next.style.opacity).toBe('0')
  expect(c.element('forge-presenter-slide-notes').innerHTML).not.toBe('Note 1.1')
  c.ready(c.current, 2)
  c.audience(position(2))
  await flush()
  expect(c.element('forge-presenter-slide-notes').innerHTML).toBe('Note 2.1')
  expect(c.element('forge-presenter-position').textContent).toContain('Title 2.1')
})
