import { type LinkState, type PresenterLink, presenterLink } from './presenter-link'
import { navigation, navigationKey, sendNavigation } from './presenter-model'
import { type ReadyMessage, ready } from './wire'

export function startAudience(window: Window, document: Document) {
  window.opener = null
  const frame = document.getElementById('forge-room-guest') as HTMLIFrameElement
  const status = document.getElementById('forge-audience-link') as HTMLElement
  const readOrigin = new URL(frame.src).origin
  let model: ReadyMessage | null = null
  let latest: { seq: number; index: number } | null = null
  let link: PresenterLink | null = null
  const initialPosition = (ready: ReadyMessage) => (ready.slides.length ? ready.current : 1)
  const report = () => {
    if (!link?.linked() || !model) return
    link.post({
      type: 'display',
      revision: model.revision,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    })
  }
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (ready(event, readOrigin, frame.contentWindow)) {
      model = event.data
      frame.inert = model.drivable && model.slides.length > 0
      if (latest && latest.index !== initialPosition(model))
        sendNavigation(frame, model, latest.index, readOrigin)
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
      if (!navigation(m) || (latest && m.seq <= latest.seq)) return
      const alreadyShowing = !latest && model && m.index === initialPosition(model)
      latest = { seq: m.seq, index: m.index }
      if (model && !alreadyShowing) sendNavigation(frame, model, m.index, readOrigin)
    })
  else show('lost')
  window.addEventListener('hashchange', () => window.location.reload())
  window.addEventListener('resize', report)
  document.addEventListener('keydown', (event) => {
    if (!link?.linked() || !navigationKey(event)) return
    event.preventDefault()
    link.post({ type: 'key', key: event.key })
  })
}
