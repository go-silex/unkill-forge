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
const position = (index: number, revision = 1, width = 1280, height = 720) => ({
  type: 'position',
  index,
  revision,
  viewport: { width, height },
  ...(index ? { key: `slide-${index}` } : {}),
})

// Notes remain private to the console and follow the audience revision, even while a request is pending.
test('presenter loads revision-specific notes and warns about mismatches and failures', async () => {
  setup()
  const first = Promise.withResolvers<Response>()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ slides: [{ key: 'slide-2', html: '<b>Next</b>' }], global: '<p>Global</p>' }),
        { status: 200 },
      ),
    )
    .mockResolvedValueOnce(new Response('', { status: 503 }))
  const p = presenter(fetch)
  p.console.message(p.current, ready)
  expect(p.view['slide-notes'].textContent).toBe('Loading')
  p.console.message(p.current, slide(1))
  first.resolve(
    new Response(JSON.stringify({ slides: [{ key: 'slide-1', html: '<p>First</p>' }], global: '' }), {
      status: 200,
    }),
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view['slide-notes']).toHaveProperty('innerHTML', '<p>First</p>')
  expect(p.view['global-notes'].textContent).toBe('No global notes')
  expect(p.view.warning.textContent).toBe('Notes 1/3')
  p.channel.receive({ type: 'hello' })
  p.channel.receive(position(2, 2))
  expect(p.view['slide-notes'].textContent).toBe('Loading')
  expect(p.view.warning.textContent).toBe('Preview 1, audience 2')
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view['slide-notes']).toHaveProperty('innerHTML', '<b>Next</b>')
  expect(p.view['global-notes']).toHaveProperty('innerHTML', '<p>Global</p>')
  p.channel.receive(position(1, 3))
  await vi.advanceTimersByTimeAsync(0)
  expect(p.view['slide-notes'].textContent).toBe('Unavailable')
  expect(p.view['global-notes'].textContent).toBe('')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/notes?revision=1',
    '/notes?revision=2',
    '/notes?revision=3',
  ])
})

test('presenter keyboard navigation holds audience positions while settling and fits the preview', async () => {
  setup()
  const p = presenter(
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ slides: [], global: '' }))),
  )
  p.console.message(p.current, ready)
  p.console.message(p.following, ready)
  p.console.message(p.current, slide(1))
  p.channel.receive({ type: 'hello' })
  const prevented = vi.fn()
  p.console.emitDocument('keydown', { key: 'End', preventDefault: prevented })
  expect(prevented).toHaveBeenCalledOnce()
  expect(p.view.position.textContent).toBe('Slide 3/3 · Title 3')
  expect(p.current.contentWindow.postMessage).toHaveBeenLastCalledWith(command(3), readOrigin)
  p.channel.receive(position(2, 1, 1600, 900))
  expect(p.view.position.textContent).toBe('Slide 3/3 · Title 3')
  await vi.advanceTimersByTimeAsync(499)
  expect(p.view.position.textContent).toBe('Slide 3/3 · Title 3')
  await vi.advanceTimersByTimeAsync(1)
  expect(p.view.position.textContent).toBe('Slide 2/3 · Title 2')
  expect(p.current.style).toMatchObject({ width: '1600px', height: '900px', transform: 'scale(0.4)' })
  p.current.parentElement.clientWidth = 800
  notifyResize()
  expect(p.current.style).toMatchObject({ transform: 'scale(0.5)' })
  p.console.emitDocument('keydown', { key: 'Home', altKey: true, preventDefault: prevented })
  expect(prevented).toHaveBeenCalledOnce()
  p.console.emitDocument('keydown', { key: 'Home', preventDefault: prevented })
  expect(p.view.position.textContent).toBe('Slide 1/3 · Title 1')
  p.view.reset.emit('click')
  expect(p.view.timer.textContent).toBe('0:00')
})

test('audience only accepts the authorized guest and drives document anchors after reconnection', async () => {
  setup()
  const a = page(`${base}#${'01'.repeat(16)}`)
  const guest = frame()
  const status = element()
  a.nodes.set('forge-room-guest', guest)
  a.nodes.set('forge-audience-link', status)
  startAudience(a.window, a.document)
  const channel = Channel.instances[0]
  channel.receive({ role: 'console', type: 'hello' })
  a.message(
    guest,
    {
      ...ready,
      slides: [],
      anchors: [
        { id: 'intro', title: 'Intro' },
        { id: 'end', title: 'End' },
      ],
    },
    'https://other.example',
  )
  channel.receive({ role: 'console', type: 'goto', index: 2 })
  expect(guest.contentWindow.postMessage).not.toHaveBeenCalled()
  a.message(guest, {
    ...ready,
    slides: [],
    anchors: [
      { id: 'intro', title: 'Intro' },
      { id: 'end', title: 'End' },
    ],
  })
  expect(guest.contentWindow.postMessage).toHaveBeenLastCalledWith(
    { forge: 1, type: 'goto', anchor: 'end' },
    readOrigin,
  )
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
  a.emit('resize')
  expect(channel.messages).toContainEqual({
    forge: 1,
    role: 'audience',
    type: 'position',
    index: 2,
    revision: 1,
    viewport: { width: 1280, height: 720 },
  })
  channel.receive({ role: 'console', type: 'goto', index: 3 })
  expect(guest.contentWindow.postMessage).toHaveBeenCalledTimes(1)
})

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
