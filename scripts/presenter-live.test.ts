import { expect, test } from 'bun:test'
import { audienceScript } from '../src/reading-room/audience-script'
import { presenterScript } from '../src/reading-room/presenter-script'

const origin = 'https://read.example'
const localDoc = 'a'.repeat(32)
const remoteDoc = 'b'.repeat(32)
const slides = [
  { index: 1, title: 'First' },
  { index: 2, title: 'Second' },
]
const ready = (document: string, revision: number) => ({
  forge: 1,
  type: 'ready',
  path: 'index.html',
  document,
  revision,
  slides,
  anchors: [],
  drivable: true,
  keyed: false,
})
const live = (document: string, revision: number, index: number, request = 0) => ({
  forge: 1,
  type: 'live-position',
  document,
  revision,
  index,
  request,
})

type Message = { type: string; request: number }
type FixtureNode = {
  src: string
  style: Record<string, string>
  dataset: Record<string, string>
  parentElement: { style: Record<string, string>; clientWidth: number }
  contentWindow: { postMessage: (message: Message) => void }
  textContent: string
  innerHTML: string
  addEventListener: () => void
}

function harness(script: string) {
  const events: Record<string, ((event: object) => void)[]> = {}
  const sent: Message[] = []
  const channels: Channel[] = []
  const nodes = new Map<string, FixtureNode>()
  const element = (): FixtureNode => ({
    src: `${origin}/guest`,
    style: {},
    dataset: {},
    parentElement: { style: {}, clientWidth: 1280 },
    contentWindow: { postMessage: (message) => sent.push(message) },
    textContent: '',
    innerHTML: '',
    addEventListener() {},
  })
  nodes.set('forge-room-guest', element())
  nodes.set('forge-presenter-next', element())
  const root = element()
  root.dataset = {
    slide: 'Slide {index}/{total}',
    section: 'Section {index}/{total}',
    unknown: 'Unknown',
    notes: '/notes',
    loading: 'Loading',
    noSlideNotes: 'No notes',
    noGlobalNotes: 'No global notes',
    revisionMismatch: 'Mismatch',
    mismatch: 'Mismatch',
  }
  nodes.set('forge-presenter', root)
  const node = (id: string) => {
    const stored = nodes.get(id)
    if (stored) return stored
    const created = element()
    nodes.set(id, created)
    return created
  }
  const document = {
    getElementById: node,
    addEventListener(name: string, listener: (event: object) => void) {
      const handlers = events[name] ?? []
      handlers.push(listener)
      events[name] = handlers
    },
    documentElement: { lang: 'en' },
    visibilityState: 'visible',
  }
  class Channel {
    onmessage: (event: object) => void = () => {}
    messages: Message[] = []
    constructor() {
      channels.push(this)
    }
    postMessage(message: Message) {
      this.messages.push(structuredClone(message))
    }
  }
  const addEventListener = (name: string, listener: (event: object) => void) => {
    const handlers = events[name] ?? []
    handlers.push(listener)
    events[name] = handlers
  }
  const fetch = async () => ({
    ok: true,
    json: async () => ({
      slides: [
        { key: 1, html: 'first note' },
        { key: 2, html: 'second note' },
      ],
      global: 'global',
    }),
  })
  new Function(
    'document',
    'window',
    'location',
    'BroadcastChannel',
    'addEventListener',
    'ResizeObserver',
    'setInterval',
    'fetch',
    'innerWidth',
    'innerHeight',
    script,
  )(
    document,
    {},
    { hash: `#${'c'.repeat(32)}` },
    Channel,
    addEventListener,
    class {
      observe() {}
    },
    () => {},
    fetch,
    1280,
    720,
  )
  return {
    events,
    sent,
    channel: channels[0],
    node,
    frame: node('forge-room-guest'),
    emit(name: string, event: object) {
      for (const listener of events[name] ?? []) listener(event)
    },
  }
}

type Harness = {
  channel: { onmessage: (event: object) => void }
  frame: FixtureNode
  emit: (name: string, event: object) => void
}
const peer = (h: Harness, message: object) =>
  h.channel.onmessage({ data: { forge: 1, role: 'audience', ...message } })
const fromFrame = (h: Harness, data: object) =>
  h.emit('message', { origin, source: h.frame.contentWindow, data })
const position = (document: string, revision: number, index: number, request = 0) => ({
  type: 'position',
  document,
  revision,
  index,
  request,
  viewport: { width: 1280, height: 720 },
})
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

test('native audience activation follows locally and closure selects only verified local notes', async () => {
  const h = harness(presenterScript)
  fromFrame(h, ready(localDoc, 2))
  fromFrame(h, live(localDoc, 2, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 2, 1))
  const catchup = h.channel.messages.findLast((m) => m.type === 'goto')
  expect(catchup).toMatchObject({ document: remoteDoc, index: 1, revision: 2 })
  peer(h, position(remoteDoc, 2, 1, catchup?.request))
  peer(h, position(remoteDoc, 2, 2))
  const command = h.sent.at(-1)
  expect(command).toMatchObject({ type: 'goto', document: localDoc, revision: 2, index: 2 })
  await flush()
  expect(h.node('forge-presenter-slide-notes').innerHTML).toBe('second note')
  peer(h, { type: 'bye' })
  expect(h.node('forge-presenter-position').textContent).toContain('First')
  expect(h.node('forge-presenter-slide-notes').innerHTML).toBe('first note')
  fromFrame(h, live(localDoc, 2, 2, command?.request))
  expect(h.node('forge-presenter-position').textContent).toContain('Second')
})

test('closing the audience preserves a pending local target so Home reverses it', () => {
  const h = harness(presenterScript)
  fromFrame(h, ready(localDoc, 2))
  fromFrame(h, live(localDoc, 2, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 2, 1))
  const catchup = h.channel.messages.findLast((m) => m.type === 'goto')
  peer(h, position(remoteDoc, 2, 1, catchup?.request))
  peer(h, position(remoteDoc, 2, 2))
  const pending = h.sent.at(-1)
  expect(pending).toMatchObject({ type: 'goto', index: 2 })
  peer(h, { type: 'bye' })
  expect(h.node('forge-presenter-position').textContent).toContain('First')
  h.emit('keydown', { key: 'Home', preventDefault() {} })
  const reverse = h.sent.at(-1)
  expect(reverse).toMatchObject({ type: 'goto', index: 1 })
  expect(reverse?.request).not.toBe(pending?.request)
  fromFrame(h, live(localDoc, 2, 2, pending?.request))
  expect(h.node('forge-presenter-position').textContent).toContain('First')
  fromFrame(h, live(localDoc, 2, 1, reverse?.request))
  expect(h.node('forge-presenter-position').textContent).toContain('First')
})

test('End during catch-up uses the new inventory length', () => {
  const h = harness(presenterScript)
  const newDoc = 'd'.repeat(32)
  fromFrame(h, ready(localDoc, 1))
  fromFrame(h, live(localDoc, 1, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 2, 0))
  peer(h, { type: 'key', key: 'End' })
  peer(h, position(remoteDoc, 2, 1))
  fromFrame(h, { ...ready(newDoc, 2), slides: [...slides, { index: 3, title: 'Third' }] })
  expect(h.sent.at(-1)).toMatchObject({ document: newDoc, index: 3, revision: 2 })
  expect(h.channel.messages.findLast((m) => m.type === 'goto')).toMatchObject({
    document: remoteDoc,
    index: 3,
    revision: 2,
  })
})

test('catch-up resolves rapid End and arrow intentions against the new inventory', () => {
  const h = harness(presenterScript)
  const newDoc = 'd'.repeat(32)
  fromFrame(h, ready(localDoc, 1))
  fromFrame(h, live(localDoc, 1, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 2, 0))
  for (const key of ['End', 'ArrowRight', 'ArrowLeft']) peer(h, { type: 'key', key })
  peer(h, position(remoteDoc, 2, 1))
  fromFrame(h, { ...ready(newDoc, 2), slides: [...slides, { index: 3, title: 'Third' }] })
  expect(h.sent.at(-1)).toMatchObject({ document: newDoc, index: 2, revision: 2 })
  expect(h.channel.messages.findLast((m) => m.type === 'goto')).toMatchObject({
    document: remoteDoc,
    index: 2,
    revision: 2,
  })
})

test('navigation on a single slide does not send redundant commands', () => {
  const h = harness(presenterScript)
  fromFrame(h, { ...ready(localDoc, 1), slides: [slides[0]] })
  fromFrame(h, live(localDoc, 1, 1))
  const before = h.sent.length
  for (const key of ['End', 'ArrowRight', 'ArrowLeft', 'Home']) {
    h.emit('keydown', { key, preventDefault() {} })
  }
  expect(h.sent).toHaveLength(before)
})

test('audience positions from another revision do not drive the local frame', () => {
  const h = harness(presenterScript)
  fromFrame(h, ready(localDoc, 2))
  fromFrame(h, live(localDoc, 2, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 1, 1))
  expect(h.channel.messages.find((m) => m.type === 'goto')).toBeUndefined()
  const before = h.sent.length
  peer(h, position(remoteDoc, 1, 2))
  expect(h.sent.length).toBe(before)
})

test('a command during revision catch-up waits for the matching inventory, then reaches both frames', () => {
  const h = harness(presenterScript)
  const newDoc = 'd'.repeat(32)
  fromFrame(h, ready(localDoc, 1))
  fromFrame(h, live(localDoc, 1, 1))
  peer(h, { type: 'hello' })
  peer(h, position(remoteDoc, 2, 0))
  peer(h, { type: 'key', key: 'End' })
  peer(h, position(remoteDoc, 2, 1))
  expect(h.channel.messages.find((m) => m.type === 'goto')).toBeUndefined()
  fromFrame(h, ready(newDoc, 2))
  const localCommand = h.sent.at(-1)
  const audienceCommand = h.channel.messages.findLast((m) => m.type === 'goto')
  expect(localCommand).toMatchObject({ document: newDoc, index: 2, revision: 2 })
  expect(audienceCommand).toMatchObject({ document: remoteDoc, index: 2, revision: 2 })
  expect(h.node('forge-presenter-position').textContent).toContain('First')
  peer(h, position(remoteDoc, 2, 2, audienceCommand?.request))
  expect(h.node('forge-presenter-position').textContent).toContain('Second')
})

test('audience resize reports a numeric request', () => {
  const h = harness(audienceScript)
  h.channel.onmessage({ data: { forge: 1, role: 'console', type: 'hello' } })
  fromFrame(h, ready(remoteDoc, 2))
  const before = h.channel.messages.length
  h.emit('resize', { type: 'resize' })
  expect(h.channel.messages).toHaveLength(before)
  fromFrame(h, live(remoteDoc, 2, 1))
  h.emit('resize', { type: 'resize' })
  expect(h.channel.messages).toHaveLength(before + 2)
  expect(h.channel.messages.at(-1)).toMatchObject({ type: 'position', index: 1, request: 0 })
})
