import { type LinkState, type PresenterLink, presenterLink } from './presenter-link'
import { type ReadyMessage, ready, slide } from './wire'

export function startAudience(window: Window, document: Document) {
  window.opener = null
  const frame = document.getElementById('forge-room-guest') as HTMLIFrameElement
  const status = document.getElementById('forge-audience-link') as HTMLElement
  const readOrigin = new URL(frame.src).origin
  const state: { model: ReadyMessage | null; index: number; key: string | undefined; pending: number } = {
    model: null,
    index: 0,
    key: undefined,
    pending: 0,
  }
  let link: PresenterLink | null = null
  const report = () => {
    if (!link || !link.linked() || !state.model) return
    const message: {
      type: string
      index: number
      revision: number
      viewport: { width: number; height: number }
      key?: string
    } = {
      type: 'position',
      index: state.index,
      revision: state.model.revision,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    }
    if (state.key !== undefined) message.key = state.key
    link.post(message)
  }
  const go = (index: number) => {
    const model = state.model
    if (!model) {
      state.pending = index
      return
    }
    if (model.slides.length) {
      if (model.drivable && index <= model.slides.length)
        frame.contentWindow!.postMessage({ forge: 1, type: 'goto', index }, readOrigin)
      return
    }
    const anchor = model.anchors[index - 1]
    if (!anchor) return
    frame.contentWindow!.postMessage({ forge: 1, type: 'goto', anchor: anchor.id }, readOrigin)
    state.index = index
    report()
  }
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (ready(event, readOrigin, frame.contentWindow)) {
      state.model = event.data
      state.index = 0
      state.key = undefined
      report()
      if (state.pending) go(state.pending)
      state.pending = 0
    } else if (slide(event, readOrigin, frame.contentWindow)) {
      state.index = event.data.index
      state.key = event.data.key
      report()
    }
  })
  const show = (linkState: LinkState) => {
    status.hidden = linkState !== 'lost'
    if (linkState === 'linked') report()
  }
  const id = window.location.hash.slice(1)
  if (/^[0-9a-f]{32}$/.test(id))
    link = presenterLink(window, document, id, 'audience', show, (m) => {
      if (
        m.type === 'goto' &&
        typeof m.index === 'number' &&
        Number.isSafeInteger(m.index) &&
        m.index > 0 &&
        m.index <= 1000
      )
        go(m.index)
    })
  else show('lost')
  window.addEventListener('hashchange', () => window.location.reload())
  window.addEventListener('resize', report)
  const keys = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Home', 'End']
  document.addEventListener('keydown', (event) => {
    if (
      !link ||
      !link.linked() ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.defaultPrevented ||
      !keys.includes(event.key)
    )
      return
    event.preventDefault()
    link.post({ type: 'key', key: event.key })
  })
}
