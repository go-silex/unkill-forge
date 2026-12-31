import { roomSessionMarker } from '../room-marker'
import { startBar } from './room-bar'
import { ready, slide } from './wire'

export function startRoom(window: Window, document: Document) {
  const frame = document.getElementById('forge-room-guest') as HTMLIFrameElement
  const status = document.getElementById('forge-room-status') as HTMLElement
  const room = document.querySelector('.forge-room') as HTMLElement | null
  const retry = document.getElementById('forge-room-retry') as HTMLElement
  const present = document.getElementById('forge-room-present') as HTMLElement
  const nav = document.getElementById('forge-room-navigation') as HTMLElement
  const previous = document.getElementById('forge-room-previous') as HTMLButtonElement
  const next = document.getElementById('forge-room-next') as HTMLButtonElement
  const position = document.getElementById('forge-room-position') as HTMLElement
  const readOrigin = new URL(frame.src).origin
  let total = 0,
    current = 0,
    timer: number
  const loading = () => {
    window.clearTimeout(timer)
    status.textContent = status.dataset.loading ?? null
    status.dataset.state = 'loading'
    retry.hidden = true
    present.hidden = true
    nav.hidden = true
    total = 0
    current = 0
    timer = window.setTimeout(() => {
      status.textContent = status.dataset.unavailable ?? null
      status.dataset.state = 'unavailable'
      retry.hidden = false
    }, 12000)
  }
  // Keys go to the document inside the guest page, which alone can pass the focus on.
  const focusDocument = () => {
    frame.focus()
    frame.contentWindow!.postMessage({ forge: 1, type: 'focus' }, readOrigin)
  }
  if (room) {
    loading()
    retry.addEventListener('click', () => {
      loading()
      // biome-ignore lint/correctness/noSelfAssign: The src setter reloads the iframe.
      frame.src = frame.src
    })
    const command = (delta: number) => {
      if (!current) return
      const index = Math.max(1, Math.min(total, current + delta))
      if (index !== current) frame.contentWindow!.postMessage({ forge: 1, type: 'goto', index }, readOrigin)
    }
    previous.addEventListener('click', () => command(-1))
    next.addEventListener('click', () => command(1))
  }
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (ready(event, readOrigin, frame.contentWindow)) {
      status.textContent = status.dataset.ready ?? null
      status.dataset.state = 'ready'
      if (!room) return
      window.clearTimeout(timer)
      retry.hidden = true
      const model = event.data
      const deck = model.slides.length > 0
      present.hidden = !deck && model.anchors.length === 0
      total =
        deck && model.drivable && model.slides.every((item, i) => item.index === i + 1)
          ? model.slides.length
          : 0
      current = 0
      nav.hidden = !total
      position.textContent = position.dataset.unknown ?? null
      previous.disabled = true
      next.disabled = true
      // Never take the focus from a person already typing or moving through the bar.
      if (document.activeElement === document.body || document.activeElement === frame) focusDocument()
    } else if (room && total && slide(event, readOrigin, frame.contentWindow) && event.data.index <= total) {
      current = event.data.index
      position.textContent = position.dataset
        .template!.replace('{index}', String(current))
        .replace('{total}', String(total))
      previous.disabled = current === 1
      next.disabled = current === total
    }
  })
  const url = new URL(window.location.href)
  url.searchParams.delete(roomSessionMarker)
  window.history.replaceState(window.history.state, '', url)
  if (room) startBar(window, document, frame, focusDocument)
}
