import { expect, test, vi } from 'vitest'
import { startAudience } from '../../src/reading-room/browser/audience-runtime'
import { startPresenter } from '../../src/reading-room/browser/presenter-runtime'
import { startRoom } from '../../src/reading-room/browser/room-runtime'

const readOrigin = 'https://read.forge.example'
const base = 'https://manage.forge.example/view/deck'
const guestUrl = `${readOrigin}/_forge/guest/deck/`
const slides = [1, 2, 3].map((index) => ({ index, key: `slide-${index}`, title: `Title ${index}` }))
const ready = {
  forge: 1,
  type: 'ready',
  path: 'index.html',
  revision: 1,
  drivable: true,
  keyed: true,
  slides,
  anchors: [],
}
const slide = (index: number) => ({ forge: 1, type: 'slide', index, key: `slide-${index}` })
const command = (index: number) => ({ forge: 1, type: 'goto', index })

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

function element(dataset: Record<string, string> = {}) {
  return {
    ...events(),
    dataset,
    textContent: '',
    hidden: false,
    disabled: false,
    open: false,
    style: {},
    removeAttribute: vi.fn(),
    toggleAttribute: vi.fn(),
  }
}

function frame() {
  return {
    ...element(),
    parentElement: { clientWidth: 640, style: {} },
    src: guestUrl,
    contentWindow: { postMessage: vi.fn() },
  }
}

function page(url: string) {
  const nodes = new Map<string, unknown>()
  const document = {
    ...events(),
    visibilityState: 'visible',
    documentElement: { lang: 'en' },
    getElementById: (id: string) => nodes.get(id) ?? null,
    querySelector: (selector: string) => nodes.get(selector) ?? null,
  }
  const window = {
    ...events(),
    location: new URL(url),
    history: { state: null, replaceState: vi.fn() },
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
    message(source: { contentWindow: unknown }, data: unknown, origin = readOrigin) {
      window.emit('message', { source: source.contentWindow, data, origin })
    },
  }
}

test('room navigates only after the guest is ready, without leaving the session marker in history', () => {
  vi.useFakeTimers()
  try {
    const room = page(`${base}?_forge_room=1&mode=review`)
    const guest = frame()
    const status = element({ loading: 'Loading', unavailable: 'Unavailable', ready: 'Ready' })
    const next = element()
    const position = element({ unknown: 'Unknown', template: '{index} / {total}' })
    room.nodes.set('forge-room-guest', guest)
    room.nodes.set('forge-room-status', status)
    room.nodes.set('forge-room-next', next)
    room.nodes.set('forge-room-position', position)
    for (const id of [
      '.forge-room',
      'forge-room-retry',
      'forge-room-present',
      'forge-room-navigation',
      'forge-room-previous',
      'forge-comments',
      'forge-room-comments-link',
    ]) {
      room.nodes.set(id, element())
    }
    startRoom(room.window, room.document)
    expect(room.history.replaceState).toHaveBeenLastCalledWith(null, '', new URL(`${base}?mode=review`))
    room.message(guest, ready, 'https://elsewhere.example')
    next.emit('click')
    expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
    vi.advanceTimersByTime(12000)
    expect(status.textContent).toBe('Unavailable')
    room.message(guest, ready)
    room.message(guest, slide(1))
    expect(status.textContent).toBe('Ready')
    expect(position.textContent).toBe('1 / 3')
    next.emit('click')
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
  } finally {
    vi.useRealTimers()
  }
})

test('audience catches up after its guest loads and the presenter marks the link lost on pagehide', async () => {
  const channels: Channel[] = []
  class Channel {
    onmessage?: (event: { data: unknown }) => void
    constructor(readonly name: string) {
      channels.push(this)
    }
    postMessage(data: unknown) {
      for (const peer of channels) {
        if (peer !== this && peer.name === this.name) queueMicrotask(() => peer.onmessage?.({ data }))
      }
    }
  }
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.stubGlobal('crypto', { getRandomValues: (buffer: Uint8Array) => buffer.fill(1) })
  vi.useFakeTimers()
  try {
    const console = page(`${base}?mode=presenter`)
    const current = frame()
    const following = frame()
    const link = element()
    const position = element()
    const next = element()
    console.nodes.set(
      'forge-presenter',
      element({ slide: 'Slide {index}/{total}', unknown: 'Unknown', linked: 'Linked', lost: 'Lost' }),
    )
    console.nodes.set('forge-room-guest', current)
    console.nodes.set('forge-presenter-next', following)
    console.nodes.set('forge-presenter-link', link)
    console.nodes.set('forge-presenter-position', position)
    console.nodes.set('forge-presenter-next-slide', next)
    for (const name of ['hint', 'clock', 'timer', 'warning', 'next-box', 'previous', 'reset', 'open']) {
      console.nodes.set(`forge-presenter-${name}`, element())
    }
    const fetch = vi.fn<typeof globalThis.fetch>()
    startPresenter(console.window, console.document, fetch, ResizeObserver)
    console.message(current, ready)
    console.message(following, ready)
    console.message(current, slide(1))
    expect(position.textContent).toBe('Slide 1/3 · Title 1')
    expect(following.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)

    const audience = page(`${base}?mode=audience#${'01'.repeat(16)}`)
    const guest = frame()
    audience.nodes.set('forge-room-guest', guest)
    audience.nodes.set('forge-audience-link', element())
    startAudience(audience.window, audience.document)
    await vi.advanceTimersByTimeAsync(0)
    expect(audience.window.opener).toBeNull()
    expect(link.textContent).toBe('Linked')
    next.emit('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
    audience.message(guest, ready)
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
    audience.message(guest, slide(2))
    await vi.advanceTimersByTimeAsync(500)
    expect(position.textContent).toBe('Slide 2/3 · Title 2')
    expect(fetch).not.toHaveBeenCalled()
    audience.emit('pagehide')
    await vi.advanceTimersByTimeAsync(0)
    expect(link.textContent).toBe('Lost')
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
