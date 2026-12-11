import { expect, test, vi } from 'vitest'
import { startAudience } from '../../src/reading-room/browser/audience-runtime'
import { startPresenter } from '../../src/reading-room/browser/presenter-runtime'
import { startRoom } from '../../src/reading-room/browser/room-runtime'

import { base, command, element, frame, page, readOrigin, ready, slide } from './reading-room-fixture'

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
    expect(guest.inert).toBe(true)
    const preventDefault = vi.fn()
    audience.emitDocument('keydown', { key: 'ArrowRight', preventDefault })
    await vi.advanceTimersByTimeAsync(0)
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(position.textContent).toBe('Slide 3/3 · Title 3')
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
    audience.message(guest, slide(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(position.textContent).toBe('Slide 3/3 · Title 3')
    expect(fetch).not.toHaveBeenCalled()
    audience.emit('pagehide')
    await vi.advanceTimersByTimeAsync(0)
    expect(link.textContent).toBe('Lost')
    const replacement = page(`${base}?mode=audience#${'01'.repeat(16)}`)
    const newGuest = frame()
    replacement.nodes.set('forge-room-guest', newGuest)
    replacement.nodes.set('forge-audience-link', element())
    startAudience(replacement.window, replacement.document)
    await vi.advanceTimersByTimeAsync(0)
    replacement.message(newGuest, { ...ready, current: 1 })
    expect(newGuest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
    expect(position.textContent).toBe('Slide 3/3 · Title 3')
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
