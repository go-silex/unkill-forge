import { afterEach, expect, test, vi } from 'vitest'
import { startAudience } from '../../src/reading-room/browser/audience-runtime'
import { startRoom } from '../../src/reading-room/browser/room-runtime'
import {
  base,
  Channel,
  command,
  element,
  frame,
  notifyResize,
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
const display = (revision = 1, width = 1280, height = 720) => ({
  type: 'display',
  revision,
  viewport: { width, height },
})
const gotos = (messages: unknown[]) =>
  messages.filter(
    (message): message is { type: 'goto'; seq: number; index: number } =>
      typeof message === 'object' && message !== null && 'type' in message && message.type === 'goto',
  )

test('notes follow the audience revision, hide slide notes during mismatch, and stay private on failure', async () => {
  setup()
  const first = Promise.withResolvers<Response>()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          slides: [{ key: 'slide-2', html: '<b>Next</b>' }],
          global: '<p>Global</p>',
        }),
      ),
    )
    .mockResolvedValueOnce(new Response('', { status: 503 }))
  const p = presenter(fetch)
  p.console.message(p.current, { ...ready, current: 2 })
  expect(p.view['slide-notes'].textContent).toBe('Loading')
  first.resolve(
    new Response(JSON.stringify({ slides: [{ key: 'slide-2', html: '<p>First</p>' }], global: '' })),
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view['slide-notes']).toHaveProperty('innerHTML', '<p>First</p>')
  p.channel.receive({ type: 'hello' })
  p.channel.receive(display(2))
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view.warning.textContent).toBe('Preview 1, audience 2')
  expect(p.view['slide-notes'].textContent).toBe('No slide notes')
  expect(p.view['global-notes']).toHaveProperty('innerHTML', '<p>Global</p>')
  p.console.message(p.current, { ...ready, revision: 2, current: 1 })
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  expect(p.view['slide-notes']).toHaveProperty('innerHTML', '<b>Next</b>')
  p.channel.receive(display(3))
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view['slide-notes'].textContent).toBe('Unavailable')
  expect(p.view['global-notes'].textContent).toBe('')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/notes?revision=1',
    '/notes?revision=2',
    '/notes?revision=3',
  ])
  expect(JSON.stringify(p.channel.messages)).not.toContain('Global')
  expect(JSON.stringify(p.channel.messages)).not.toContain('Next</b>')
})

test('console owns target through rapid reversals, guest reports and audience reconnects', () => {
  setup()
  const p = presenter(
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('{"slides":[],"global":""}')),
  )
  p.console.message(p.current, { ...ready, current: 2 })
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  expect(p.current.inert).toBe(true)
  p.channel.receive({ type: 'hello' })
  const initial = gotos(p.channel.messages).at(-1)!
  expect(initial.index).toBe(2)
  expect(Number.isSafeInteger(initial.seq) && initial.seq > 0).toBe(true)
  const prevented = vi.fn()
  p.console.emitDocument('keydown', { key: 'ArrowRight', preventDefault: prevented })
  p.console.emitDocument('keydown', { key: 'ArrowLeft', preventDefault: prevented })
  const moves = gotos(p.channel.messages)
  expect(moves.slice(-2).map(({ index }) => index)).toEqual([3, 2])
  expect(moves.at(-2)!.seq).toBeGreaterThan(initial.seq)
  expect(moves.at(-1)!.seq).toBeGreaterThan(moves.at(-2)!.seq)
  const last = moves.at(-1)!
  p.console.message(frame(), slide(1))
  p.console.message(p.current, slide(1), 'https://other.example')
  p.console.message(p.current, slide(3))
  p.channel.receive({ type: 'position', index: 3, revision: 1, viewport: { width: 1280, height: 720 } })
  p.channel.receive({ ...display(), index: 3, key: 'slide-3' })
  vi.advanceTimersByTime(600)
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  p.channel.receive({ type: 'bye' })
  p.console.message(p.current, slide(1))
  p.channel.receive({ type: 'hello' })
  expect(gotos(p.channel.messages).at(-1)).toMatchObject(last)
  p.channel.receive(display())
  expect(gotos(p.channel.messages).at(-1)).toMatchObject(last)
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
})

test('a guest ready for a shorter document cannot replace the established target', () => {
  setup()
  const p = presenter()
  p.console.message(p.current, { ...ready, current: 3 })
  p.channel.receive({ type: 'hello' })
  const target = gotos(p.channel.messages).at(-1)
  expect(target).toMatchObject({ index: 3 })
  p.console.message(p.current, {
    ...ready,
    path: 'chapter.html',
    current: 1,
    slides: ready.slides.slice(0, 2),
  })
  expect(p.view.position.textContent).toBe('Position 3 is unavailable')
  expect(p.current.contentWindow.postMessage).not.toHaveBeenCalled()
  expect(gotos(p.channel.messages).at(-1)).toEqual(target)
  p.channel.receive({ type: 'bye' })
  p.channel.receive({ type: 'hello' })
  expect(gotos(p.channel.messages).at(-1)).toEqual(target)
  p.console.message(p.current, { ...ready, current: 1 })
  expect(p.current.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
})

test('only the older preview reloads when frames load across a publication', () => {
  setup()
  const p = presenter()
  const src = p.following.src
  const reload = vi.fn()
  Object.defineProperty(p.following, 'src', { get: () => src, set: reload })
  p.console.message(p.current, { ...ready, revision: 2, current: 1 })
  p.console.message(p.following, { ...ready, instant: true })
  expect(reload).toHaveBeenCalledOnce()
  expect(p.view['next-box'].hidden).toBe(true)
  p.console.message(p.following, { ...ready, revision: 2, instant: true })
  expect(p.view['next-box'].hidden).toBe(false)
  expect(p.following.contentWindow.postMessage).toHaveBeenLastCalledWith(
    { ...command(2), instant: true },
    readOrigin,
  )
})

test('draft refresh preserves target and viewport; instant is restricted to matching declared next previews', () => {
  setup()
  const p = presenter(
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('{"slides":[],"global":""}')),
  )
  const reloadCurrent = vi.fn()
  const reloadNext = vi.fn()
  for (const [guest, reload] of [
    [p.current, reloadCurrent],
    [p.following, reloadNext],
  ] as const) {
    let src = guest.src
    Object.defineProperty(guest, 'src', {
      get: () => src,
      set: (value: string) => {
        src = value
        reload(value)
      },
    })
  }
  p.console.message(p.current, ready)
  expect(p.view.position.textContent).toBe('Slide 1/3 · Title 1')
  p.console.message(p.following, { ...ready, path: 'other.html', instant: true })
  expect(p.following.contentWindow.postMessage).not.toHaveBeenCalled()
  p.console.message(p.following, { ...ready, instant: true })
  expect(p.following.contentWindow.postMessage).toHaveBeenLastCalledWith(
    { ...command(2), instant: true },
    readOrigin,
  )
  p.console.emitDocument('keydown', { key: 'ArrowRight', preventDefault: vi.fn() })
  expect(p.current.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
  p.channel.receive({ type: 'hello' })
  p.channel.receive(display(2, 1600, 900))
  expect(reloadCurrent).toHaveBeenCalledOnce()
  expect(reloadNext).toHaveBeenCalledOnce()
  expect(p.current.style).toMatchObject({ width: '1600px', height: '900px', transform: 'scale(0.4)' })
  p.current.parentElement.clientWidth = 800
  notifyResize()
  expect(p.current.style).toMatchObject({ transform: 'scale(0.5)' })
  p.console.message(p.current, { ...ready, revision: 2, current: 1 })
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  expect(p.current.style).toMatchObject({ width: '1600px', height: '900px' })
  p.following.contentWindow.postMessage.mockClear()
  p.console.message(p.following, { ...ready, revision: 1, instant: true })
  expect(p.following.contentWindow.postMessage).not.toHaveBeenCalled()
  p.console.message(p.following, { ...ready, revision: 2 })
  expect(p.following.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
})

test('follow-only slides track local reports while document anchors begin at one without scrolling', () => {
  setup()
  const p = presenter()
  p.console.message(p.current, { ...ready, drivable: false })
  expect(p.current.inert).toBe(false)
  p.console.message(p.current, slide(2))
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  p.console.message(p.current, slide(3))
  expect(p.view.position.textContent).toBe('Slide 3/3 · Title 3')
  const anchors = presenter()
  anchors.console.message(anchors.current, {
    ...ready,
    slides: [],
    anchors: [
      { id: 'intro', title: 'Intro' },
      { id: 'end', title: 'End' },
    ],
  })
  expect(anchors.view.position.textContent).toBe('Section 1/2 · Intro')
  expect(anchors.current.contentWindow.postMessage).not.toHaveBeenCalled()
  anchors.channel.receive({ type: 'hello' })
  expect(gotos(anchors.channel.messages)).toEqual([])
  anchors.view['next-slide'].emit('click')
  anchors.view.previous.emit('click')
  expect(gotos(anchors.channel.messages).map(({ index }) => index)).toEqual([2, 1])
})

test('audience coalesces commands, rejects stale sequences and reports display without position', () => {
  setup()
  const a = page(`${base}#${'01'.repeat(16)}`)
  const guest = frame()
  const status = element()
  a.nodes.set('forge-room-guest', guest)
  a.nodes.set('forge-audience-link', status)
  startAudience(a.window, a.document)
  const channel = Channel.instances[0]
  channel.receive({ role: 'console', type: 'hello' })
  channel.receive({ role: 'console', type: 'goto', seq: 3, index: 3 })
  channel.receive({ role: 'console', type: 'goto', seq: 2, index: 2 })
  channel.receive({ role: 'console', type: 'goto', seq: 4, index: 2 })
  a.message(guest, ready, 'https://other.example')
  expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
  a.message(guest, { ...ready, current: 1 })
  expect(guest.inert).toBe(true)
  expect(guest.contentWindow.postMessage).toHaveBeenCalledTimes(1)
  expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
  channel.receive({ role: 'console', type: 'goto', seq: 4, index: 3 })
  channel.receive({ role: 'console', type: 'goto', seq: 3, index: 3 })
  channel.receive({ role: 'console', type: 'goto', seq: 0, index: 3 })
  channel.receive({ role: 'console', type: 'goto', seq: Number.MAX_SAFE_INTEGER + 1, index: 3 })
  expect(guest.contentWindow.postMessage).toHaveBeenCalledTimes(1)
  channel.receive({ role: 'console', type: 'goto', seq: 5, index: 3 })
  expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
  a.message(guest, slide(1))
  a.emit('resize')
  expect(channel.messages).toContainEqual({ forge: 1, role: 'audience', ...display() })
  expect(channel.messages).not.toContainEqual(expect.objectContaining({ type: 'position' }))
  const beforeGuestReport = channel.messages.length
  a.message(guest, { forge: 1, type: 'key', key: 'ArrowLeft' })
  expect(channel.messages).toHaveLength(beforeGuestReport)
  const preventDefault = vi.fn()
  a.emitDocument('keydown', { key: 'ArrowRight', preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(channel.messages).toContainEqual({ forge: 1, role: 'audience', type: 'key', key: 'ArrowRight' })
  channel.receive({ role: 'console', type: 'bye' })
  expect(status.hidden).toBe(false)
  a.emitDocument('keydown', { key: 'ArrowLeft', preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  channel.receive({ role: 'console', type: 'hello' })
  expect(status.hidden).toBe(true)
})

test.each([true, false])(
  'audience replays an explicit return to the first anchor (ready first: %s)',
  (readyFirst) => {
    setup()
    const a = page(`${base}#${'01'.repeat(16)}`)
    const guest = frame()
    a.nodes.set('forge-room-guest', guest)
    a.nodes.set('forge-audience-link', element())
    startAudience(a.window, a.document)
    const channel = Channel.instances[0]
    channel.receive({ role: 'console', type: 'hello' })
    const anchoredPage = {
      ...ready,
      slides: [],
      anchors: [
        { id: 'intro', title: 'Intro' },
        { id: 'end', title: 'End' },
      ],
    }
    if (readyFirst) a.message(guest, anchoredPage)
    expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
    channel.receive({ role: 'console', type: 'goto', seq: 3, index: 1 })
    if (!readyFirst) a.message(guest, anchoredPage)
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(
      { forge: 1, type: 'goto', anchor: 'intro' },
      readOrigin,
    )
    channel.receive({ role: 'console', type: 'goto', seq: 4, index: 2 })
    expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(
      { forge: 1, type: 'goto', anchor: 'end' },
      readOrigin,
    )
  },
)

test('room retries an unavailable guest, resets navigation and opens comments', () => {
  setup()
  const r = page(base)
  const guest = frame()
  const status = element({ loading: 'Loading', unavailable: 'Unavailable', ready: 'Ready' })
  const retry = element()
  const comments = element()
  const commentsLink = element()
  const previous = element()
  const next = element()
  const nav = element()
  const positionNode = element({ unknown: 'Unknown', template: '{index}/{total}' })
  r.nodes.set('forge-room-guest', guest)
  r.nodes.set('forge-room-status', status)
  r.nodes.set('forge-room-retry', retry)
  r.nodes.set('forge-comments', comments)
  r.nodes.set('forge-room-comments-link', commentsLink)
  r.nodes.set('forge-room-previous', previous)
  r.nodes.set('forge-room-next', next)
  r.nodes.set('forge-room-navigation', nav)
  r.nodes.set('forge-room-position', positionNode)
  r.nodes.set('forge-room-present', element())
  r.nodes.set('.forge-room', element())
  startRoom(r.window, r.document)
  vi.advanceTimersByTime(12000)
  expect(retry.hidden).toBe(false)
  retry.emit('click')
  expect(status.textContent).toBe('Loading')
  expect(retry.hidden).toBe(true)
  r.message(guest, ready)
  r.message(guest, slide(3))
  expect(next.disabled).toBe(true)
  previous.emit('click')
  expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(command(2), readOrigin)
  commentsLink.emit('click')
  expect(comments.open).toBe(true)
  r.message(guest, { ...ready, drivable: false })
  expect(nav.hidden).toBe(true)
  expect(positionNode.textContent).toBe('Unknown')
})
