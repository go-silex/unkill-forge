import { vi } from 'vitest'
import { startPresenter } from '../../src/reading-room/browser/presenter-runtime'

export const readOrigin = 'https://read.forge.example'
export const base = 'https://manage.forge.example/view/deck'
const guestUrl = `${readOrigin}/_forge/guest/deck/`
const slides = [1, 2, 3].map((index) => ({ index, key: `slide-${index}`, title: `Title ${index}` }))
export const ready = {
  forge: 1,
  type: 'ready',
  path: 'index.html',
  revision: 1,
  drivable: true,
  keyed: true,
  slides,
  anchors: [],
}
export const slide = (index: number) => ({ forge: 1, type: 'slide', index, key: `slide-${index}` })
export const command = (index: number) => ({ forge: 1, type: 'goto', index })

function events() {
  const listeners = new Map<string, ((event: unknown) => void)[]>()
  return {
    addEventListener(name: string, handler: (event: unknown) => void) {
      const entries = listeners.get(name)
      if (entries) entries.push(handler)
      else listeners.set(name, [handler])
    },
    emit(name: string, event?: unknown) {
      for (const receive of listeners.get(name) ?? []) receive(event)
    },
  }
}

export function element(dataset: Record<string, string> = {}) {
  return {
    ...events(),
    dataset,
    textContent: '',
    hidden: false,
    disabled: false,
    inert: false,
    open: false,
    style: {},
    removeAttribute: vi.fn(),
    toggleAttribute: vi.fn(),
    setAttribute: vi.fn(),
    focus: vi.fn(),
    href: '',
  }
}

export function frame() {
  return {
    ...element(),
    parentElement: { clientWidth: 640, style: {} },
    src: guestUrl,
    contentWindow: { postMessage: vi.fn() },
  }
}

export function page(url: string) {
  const nodes = new Map<string, unknown>()
  const document = {
    ...events(),
    visibilityState: 'visible',
    fullscreenEnabled: false,
    documentElement: { lang: 'en' },
    getElementById: (id: string) => nodes.get(id) ?? null,
    querySelector: (selector: string) => nodes.get(selector) ?? null,
  }
  const window = {
    ...events(),
    location: new URL(url),
    history: { state: null, replaceState: vi.fn() },
    sessionStorage: { getItem: () => null },
    innerWidth: 1280,
    innerHeight: 720,
    opener: {},
    open: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
  }
  return {
    window: window as unknown as Window,
    document: document as unknown as Document,
    nodes,
    history: window.history,
    emit: window.emit,
    emitDocument: document.emit,
    message(source: { contentWindow: unknown }, data: unknown, origin = readOrigin) {
      window.emit('message', { source: source.contentWindow, data, origin })
    },
  }
}

// The nodes every reading room page renders, unless a test sets its own.
export function room(url: string, own: Record<string, unknown>) {
  const view = page(url)
  for (const id of [
    '.forge-room',
    'forge-room-retry',
    'forge-room-present',
    'forge-room-navigation',
    'forge-room-previous',
    'forge-room-next',
    ...['comments', 'share', 'details'].flatMap((name) => [
      `forge-room-${name}`,
      `forge-room-panel-${name}`,
      `forge-room-panel-${name}-close`,
    ]),
    'forge-room-back',
    'forge-room-fullscreen',
  ])
    view.nodes.set(id, element())
  for (const [id, node] of Object.entries(own)) view.nodes.set(id, node)
  return view
}

export class Channel {
  static instances: Channel[] = []
  onmessage?: (event: { data: unknown }) => void
  messages: unknown[] = []
  constructor(readonly name: string) {
    Channel.instances.push(this)
  }
  postMessage(message: unknown) {
    this.messages.push(message)
  }
  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: { forge: 1, role: 'audience', ...message } })
  }
}
class ResizeObserver {
  static callbacks: (() => void)[] = []
  constructor(callback: ResizeObserverCallback) {
    ResizeObserver.callbacks.push(() => callback([], this))
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
export function setup() {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2025-01-01T12:00:00Z'))
  Channel.instances = []
  ResizeObserver.callbacks = []
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.stubGlobal('crypto', { getRandomValues: (buffer: Uint8Array) => buffer.fill(1) })
}
export function presenter(
  fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('{"slides":[],"global":""}')),
) {
  const console = page(`${base}?mode=presenter`)
  const current = frame()
  const following = frame()
  console.nodes.set(
    'forge-presenter',
    element({
      slide: 'Slide {index}/{total}',
      section: 'Section {index}/{total}',
      unknown: 'Unknown',
      targetUnavailable: 'Position {index} is unavailable',
      notes: '/notes',
      linked: 'Linked',
      lost: 'Lost',
      waiting: 'Waiting',
      unavailable: 'Unavailable',
      loading: 'Loading',
      noSlideNotes: 'No slide notes',
      noGlobalNotes: 'No global notes',
      mismatch: 'Notes {notes}/{slides}',
      revisionMismatch: 'Preview {preview}, audience {audience}',
      audience: '/audience',
      window: 'presenter',
    }),
  )
  console.nodes.set('forge-room-guest', current)
  console.nodes.set('forge-presenter-next', following)
  const view: Record<string, ReturnType<typeof element>> = {}
  for (const name of [
    'position',
    'hint',
    'clock',
    'timer',
    'link',
    'warning',
    'next-box',
    'slide-notes',
    'global-notes',
    'previous',
    'next-slide',
    'reset',
    'open',
  ]) {
    view[name] = element()
    console.nodes.set(`forge-presenter-${name}`, view[name])
  }
  startPresenter(console.window, console.document, fetch, ResizeObserver)
  return { console, current, following, view, fetch, channel: Channel.instances.at(-1)! }
}

export function notifyResize() {
  ResizeObserver.callbacks[0]()
}
