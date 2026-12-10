import { afterEach, expect, test, vi } from 'vitest'
import { startAudience } from '../../src/reading-room/browser/audience-runtime'
import { startRoom } from '../../src/reading-room/browser/room-runtime'
import {
  base,
  Channel,
  element,
  frame,
  page,
  presenter,
  readOrigin,
  ready,
  setup,
  slide,
} from './reading-room-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('audience detects an absent console, reconnects, and honors a hidden peer until bye', () => {
  setup()
  const a = page(`${base}#${'01'.repeat(16)}`)
  const guest = frame()
  const status = element()
  a.nodes.set('forge-room-guest', guest)
  a.nodes.set('forge-audience-link', status)
  startAudience(a.window, a.document)
  const channel = Channel.instances[0]
  vi.advanceTimersByTime(8000)
  expect(status.hidden).toBe(false)
  channel.receive({ role: 'console', type: 'hello', hidden: true })
  expect(status.hidden).toBe(true)
  vi.advanceTimersByTime(20000)
  expect(status.hidden).toBe(true)
  channel.receive({ role: 'console', type: 'bye' })
  expect(status.hidden).toBe(false)
  const before = channel.messages.length
  a.emit('pagehide')
  expect(channel.messages.at(-1)).toEqual({ forge: 1, role: 'audience', type: 'bye' })
  a.emit('pageshow', { persisted: false })
  expect(channel.messages.length).toBe(before + 1)
  a.emit('pageshow', { persisted: true })
  expect(channel.messages.at(-1)).toMatchObject({ type: 'hello' })
  const invalid = page(`${base}#bad-id`)
  const badStatus = element()
  invalid.nodes.set('forge-room-guest', frame())
  invalid.nodes.set('forge-audience-link', badStatus)
  startAudience(invalid.window, invalid.document)
  expect(badStatus.hidden).toBe(false)
  expect(Channel.instances).toHaveLength(1)
})

test('presenter navigates sections, reuses the audience window, and resets its timer', async () => {
  setup()
  const p = presenter(
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ slides: [], global: '' }))),
  )
  const popup = { closed: false, focus: vi.fn() }
  vi.mocked(p.console.window.open).mockReturnValue(popup as unknown as Window)
  p.console.message(p.current, {
    ...ready,
    slides: [],
    anchors: [
      { id: 'one', title: 'First' },
      { id: 'two', title: 'Second' },
    ],
  })
  p.console.message(p.following, {
    ...ready,
    slides: [],
    anchors: [
      { id: 'one', title: 'First' },
      { id: 'two', title: 'Second' },
    ],
  })
  expect(p.view.position.textContent).toBe('Section 1/2 · First')
  expect(p.following.contentWindow.postMessage).toHaveBeenLastCalledWith(
    { forge: 1, type: 'goto', anchor: 'two' },
    readOrigin,
  )
  p.view['next-slide'].emit('click')
  expect(p.current.contentWindow.postMessage).toHaveBeenLastCalledWith(
    { forge: 1, type: 'goto', anchor: 'two' },
    readOrigin,
  )
  expect(p.view['next-box'].hidden).toBe(true)
  await vi.advanceTimersByTimeAsync(61000)
  expect(p.view.timer.textContent).toBe('1:01')
  p.view.reset.emit('click')
  expect(p.view.timer.textContent).toBe('0:00')
  p.view.open.emit('click')
  p.view.open.emit('click')
  expect(p.console.window.open).toHaveBeenCalledOnce()
  expect(popup.focus).toHaveBeenCalledOnce()
  p.view.previous.emit('click')
  expect(p.view.position.textContent).toBe('Section 1/2 · First')
})

test('room ignores out-of-range slides and disables deck navigation for nonsequential models', () => {
  setup()
  const r = page(base)
  const guest = frame()
  const status = element({ loading: 'Loading', ready: 'Ready' })
  const nav = element()
  const positionNode = element({ unknown: 'Unknown', template: '{index}/{total}' })
  r.nodes.set('forge-room-guest', guest)
  r.nodes.set('forge-room-status', status)
  r.nodes.set('forge-room-navigation', nav)
  r.nodes.set('forge-room-position', positionNode)
  for (const id of [
    '.forge-room',
    'forge-room-retry',
    'forge-room-present',
    'forge-room-previous',
    'forge-room-next',
    'forge-comments',
    'forge-room-comments-link',
  ])
    r.nodes.set(id, element())
  startRoom(r.window, r.document)
  r.message(guest, ready)
  r.message(guest, slide(4))
  expect(positionNode.textContent).toBe('Unknown')
  r.message(guest, { ...ready, slides: [ready.slides[1]] })
  expect(nav.hidden).toBe(true)
  r.message(guest, slide(1))
  expect(positionNode.textContent).toBe('Unknown')
})
