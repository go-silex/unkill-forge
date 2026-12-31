import { expect, test, vi } from 'vitest'
import { startAudience } from '../../src/reading-room/browser/audience-runtime'
import { startPresenter } from '../../src/reading-room/browser/presenter-runtime'
import { startRoom } from '../../src/reading-room/browser/room-runtime'

import { base, command, element, frame, page, readOrigin, ready, room, slide } from './reading-room-fixture'

test('room navigates only after the guest is ready, without leaving the session marker in history', () => {
  vi.useFakeTimers()
  try {
    const guest = frame()
    const status = element({ loading: 'Loading', unavailable: 'Unavailable', ready: 'Ready' })
    const next = element()
    const position = element({ unknown: 'Unknown', template: '{index} / {total}' })
    const view = room(`${base}?_forge_room=1&mode=review`, {
      'forge-room-guest': guest,
      'forge-room-status': status,
      'forge-room-next': next,
      'forge-room-position': position,
    })
    startRoom(view.window, view.document)
    expect(view.history.replaceState).toHaveBeenLastCalledWith(null, '', new URL(`${base}?mode=review`))
    view.message(guest, ready, 'https://elsewhere.example')
    next.emit('click')
    expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
    vi.advanceTimersByTime(12000)
    expect(status.textContent).toBe('Unavailable')
    view.message(guest, ready)
    view.message(guest, slide(1))
    expect(status.textContent).toBe('Ready')
    expect(position.textContent).toBe('1 / 3')
    next.emit('click')
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
  } finally {
    vi.useRealTimers()
  }
})

test('one panel at a time, opened and closed in place, with links that still say where they lead', () => {
  const view = room(`${base}?_forge_room=1&panel=comments`, {
    'forge-room-guest': frame(),
    'forge-room-status': element(),
    'forge-room-position': element({ template: '' }),
  })
  const closed = `${base}?_forge_room=1`
  const panel = (name: string, hidden: boolean) => {
    const parts = {
      panel: { ...element(), hidden },
      link: { ...element(), href: hidden ? `${closed}&panel=${name}` : closed },
      close: { ...element(), href: closed },
      title: element(),
    }
    view.nodes.set(`forge-room-${name}`, parts.link)
    view.nodes.set(`forge-room-panel-${name}`, parts.panel)
    view.nodes.set(`forge-room-panel-${name}-close`, parts.close)
    view.nodes.set(`forge-room-panel-${name}-title`, parts.title)
    return parts
  }
  const comments = panel('comments', false)
  const share = panel('share', true)
  startRoom(view.window, view.document)
  const click = (node: ReturnType<typeof element>, modifiers = {}) => {
    const event = { preventDefault: vi.fn(), ...modifiers }
    node.emit('click', event)
    return event.preventDefault.mock.calls.length > 0
  }

  expect(click(share.link)).toBe(true)
  expect([comments.panel.hidden, share.panel.hidden]).toEqual([true, false])
  expect(view.history.replaceState).toHaveBeenLastCalledWith(null, '', `${base}?panel=share`)
  expect(share.title.focus).toHaveBeenCalled()
  expect([share.link.href, comments.link.href]).toEqual([closed, `${closed}&panel=comments`])

  // A new tab is the browser's business.
  expect(click(comments.link, { ctrlKey: true })).toBe(false)
  expect(share.panel.hidden).toBe(false)

  expect(click(share.close)).toBe(true)
  expect([comments.panel.hidden, share.panel.hidden]).toEqual([true, true])
  expect(view.history.replaceState).toHaveBeenLastCalledWith(null, '', base)
  expect(share.link.focus).toHaveBeenCalled()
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
