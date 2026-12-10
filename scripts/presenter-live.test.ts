import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { audienceScript } from '../src/reading-room/audience-script'
import { presenterScript } from '../src/reading-room/presenter-script'

const origin = 'https://read.example'
const consoleDoc = 'a'.repeat(32)
const audienceDoc = 'b'.repeat(32)

type Message = Record<string, unknown> & { type?: string; index?: number; request?: number }
type Handler = (event?: unknown) => void
type Element = {
  dataset: Record<string, string>
  style: Record<string, string>
  parentElement: { style: Record<string, string>; clientWidth: number }
  src: string
  hidden: boolean
  textContent: string
  innerHTML: string
  contentWindow: { postMessage: (message: Message) => void }
  addEventListener: (name: string, fn: Handler) => void
  click: () => void
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a value')
  return value
}

function harness() {
  const channels: Channel[] = []
  const deliveries: Array<() => void> = []
  const notesCalls: string[] = []
  class Channel {
    onmessage: ((event: { data: Message }) => void) | null = null
    name: string
    constructor(name: string) {
      this.name = name
      channels.push(this)
    }
    postMessage(data: Message) {
      for (const peer of channels)
        if (peer !== this && peer.name === this.name) deliveries.push(() => peer.onmessage?.({ data }))
    }
  }
  const drain = () => {
    while (deliveries.length) deliveries.shift()?.()
  }
  function windowHarness(kind: 'console' | 'audience') {
    const listeners = new Map<string, Handler[]>()
    const elements = new Map<string, Element>()
    const sent: Message[] = []
    const add = (name: string, fn: Handler) => listeners.set(name, [...(listeners.get(name) || []), fn])
    const emit = (name: string, event: unknown) => {
      for (const fn of listeners.get(name) || []) fn(event)
    }
    const element = (id: string) => {
      if (!elements.has(id)) {
        const handlers = new Map<string, Handler>()
        const e: Element = {
          dataset: {},
          style: {},
          parentElement: { style: {}, clientWidth: 1280 },
          src: `${origin}/guest`,
          hidden: false,
          textContent: '',
          innerHTML: '',
          contentWindow: { postMessage: (message: Message) => sent.push({ frame: id, ...message }) },
          addEventListener: (name: string, fn: Handler) => handlers.set(name, fn),
          click: () => handlers.get('click')?.(),
        }
        elements.set(id, e)
      }
      return required(elements.get(id))
    }
    element('forge-presenter').dataset = {
      notes: '/notes',
      slide: '{index}/{total}',
      section: '{index}/{total}',
      unknown: '?',
      unavailable: 'unavailable',
      loading: 'loading',
      noSlideNotes: 'empty',
      noGlobalNotes: 'empty',
      revisionMismatch: 'mismatch',
      mismatch: 'mismatch',
      audience: '/audience',
      window: 'audience',
    }
    const document = {
      getElementById: element,
      addEventListener: add,
      visibilityState: 'visible',
      documentElement: { lang: 'en' },
    }
    const context = {
      document,
      window: { open: () => null },
      addEventListener: add,
      URL,
      Uint8Array,
      Map,
      Set,
      Date,
      crypto: { getRandomValues: (bytes: Uint8Array) => bytes.fill(1) },
      location: { hash: `#${'01'.repeat(16)}`, reload() {} },
      innerWidth: 1280,
      innerHeight: 720,
      BroadcastChannel: Channel,
      setInterval() {},
      setTimeout() {
        return 1
      },
      ResizeObserver: class {
        observe() {}
      },
      fetch: (url: string) => {
        notesCalls.push(url)
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              slides: [
                { key: 1, html: 'first note' },
                { key: 3, html: 'last note' },
              ],
              global: '',
            }),
        })
      },
    }
    runInNewContext(kind === 'console' ? presenterScript : audienceScript, context)
    return {
      element,
      emit,
      sent,
      guest: (message: Message, frame = 'forge-room-guest') =>
        emit('message', {
          origin,
          source: element(frame).contentWindow,
          data: message,
        }),
      key: (key: string) => emit('keydown', { key, preventDefault() {} }),
    }
  }
  const console = windowHarness('console')
  const audience = windowHarness('audience')
  // The audience's initial hello links both peers; messages are delivered asynchronously.
  drain()
  return { console, audience, drain, notesCalls }
}

const ready = (revision: number, length: number, extra: Message = {}) => ({
  forge: 1,
  type: 'ready',
  path: 'deck.html',
  revision,
  drivable: length > 1,
  keyed: false,
  slides: Array.from({ length }, (_, i) => ({ index: i + 1, title: '' })),
  anchors: [],
  ...extra,
})
const live = (document: string, revision: number, index: number, request = 0) => ({
  forge: 1,
  type: 'live-position',
  document,
  revision,
  index,
  request,
})

test('opening a live audience waits for its first position and syncs only a difference', () => {
  for (const audienceIndex of [1, 2]) {
    const h = harness()
    h.console.guest(ready(2, 3, { liveReady: true, document: consoleDoc }))
    h.console.guest(live(consoleDoc, 2, 1))
    h.audience.guest(ready(2, 3, { liveReady: true, document: audienceDoc }))
    h.drain()
    expect(h.console.sent).toEqual([])
    expect(h.audience.sent).toEqual([])
    h.audience.guest(live(audienceDoc, 2, audienceIndex))
    h.drain()
    expect(h.console.sent).toEqual([])
    const commands = h.audience.sent.filter((message) => message.type === 'goto')
    if (audienceIndex === 1) expect(commands).toEqual([])
    else {
      expect(commands).toHaveLength(1)
      expect(commands[0]).toMatchObject({ index: 1, document: audienceDoc, revision: 2 })
    }
  }
})

test('disconnect while End awaits a newer inventory retains the local intent and notes', async () => {
  const h = harness()
  h.console.guest(ready(1, 1))
  h.audience.guest(ready(2, 3, { liveReady: true, document: audienceDoc }))
  h.drain()
  h.console.key('End')
  h.audience.emit('pagehide', {})
  h.drain()
  expect(h.console.sent).toEqual([])
  expect(h.audience.sent).toEqual([])
  h.console.guest(ready(2, 3, { liveReady: true, document: consoleDoc }))
  const command = required(h.console.sent.filter((message) => message.type === 'goto').at(-1))
  expect(command).toMatchObject({ index: 3, document: consoleDoc, revision: 2 })
  expect(h.audience.sent).toEqual([])
  h.console.guest(live(consoleDoc, 2, 3, command.request))
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(h.console.element('forge-presenter-position').textContent).toBe('3/3')
  expect(h.console.element('forge-presenter-slide-notes').innerHTML).toBe('last note')
})

test('new explicit audience holds End through legacy inventory catch-up and reverses after close', async () => {
  const h = harness()
  h.console.guest(ready(1, 1))
  h.audience.guest(ready(2, 3, { liveReady: true, document: audienceDoc }))
  h.drain()
  h.console.key('End')
  h.drain()
  expect(h.console.sent).toEqual([])
  expect(h.audience.sent).toEqual([])
  h.console.guest(ready(2, 3, { liveReady: true, document: consoleDoc }))
  h.drain()
  const local = required(h.console.sent.filter((m) => m.type === 'goto').at(-1))
  const remote = required(h.audience.sent.filter((m) => m.type === 'goto').at(-1))
  expect([local.index, remote.index]).toEqual([3, 3])
  expect([local.document, remote.document]).toEqual([consoleDoc, audienceDoc])
  h.console.guest(live(consoleDoc, 2, 3, local.request))
  h.audience.guest(live(audienceDoc, 2, 3, remote.request))
  h.drain()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(h.console.element('forge-presenter-slide-notes').innerHTML).toBe('last note')
  h.audience.emit('pagehide', {})
  h.drain()
  expect(h.console.element('forge-presenter-slide-notes').innerHTML).toBe('last note')
  h.console.key('Home')
  const home = required(h.console.sent.filter((m) => m.type === 'goto').at(-1))
  expect(home.index).toBe(1)
  expect(home.request).toBeGreaterThan(required(local.request))
  h.console.guest(live(consoleDoc, 2, 3, local.request))
  expect(h.console.element('forge-presenter-position').textContent).toBe('3/3')
  h.console.guest(live(consoleDoc, 2, 1, home.request))
  expect(h.console.element('forge-presenter-position').textContent).toBe('1/3')
})

test('legacy navigation remains immediate and sends no scoped messages', () => {
  const h = harness()
  h.console.guest(ready(1, 3))
  h.audience.guest(ready(1, 3))
  h.console.guest({ forge: 1, type: 'slide', index: 1 })
  h.audience.guest({ forge: 1, type: 'slide', index: 1 })
  h.drain()
  h.console.sent.length = 0
  h.audience.sent.length = 0
  h.console.key('ArrowRight')
  h.drain()
  expect(h.console.element('forge-presenter-position').textContent).toBe('2/3')
  expect(h.console.sent.filter((m) => m.type === 'goto')).toEqual([
    { frame: 'forge-room-guest', forge: 1, type: 'goto', index: 2 },
  ])
  expect(h.audience.sent.filter((m) => m.type === 'goto')).toEqual([
    { frame: 'forge-room-guest', forge: 1, type: 'goto', index: 2 },
  ])
  expect(h.notesCalls.every((url) => url === '/notes?revision=1')).toBe(true)
})
