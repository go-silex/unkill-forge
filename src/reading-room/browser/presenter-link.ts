export type LinkState = 'waiting' | 'linked' | 'lost'
export type LinkMessage = Record<string, unknown> & { type?: unknown }

export interface PresenterLink {
  post(message: LinkMessage): void
  linked(): boolean
}

export function presenterLink(
  window: Window,
  document: Document,
  id: string,
  role: 'console' | 'audience',
  onState: (state: LinkState) => void,
  onMessage: (message: LinkMessage) => void,
) {
  const channel = new BroadcastChannel('forge-presenter:' + id)
  const peer = role === 'console' ? 'audience' : 'console'
  const opened = Date.now()
  let heard = 0
  let away = false
  let gone = false
  let state: LinkState = 'waiting'
  const set = (next: LinkState) => {
    if (next === state) return
    state = next
    onState(next)
  }
  const post = (message: LinkMessage) => channel.postMessage(Object.assign({}, message, { forge: 1, role }))
  const hello = () => {
    if (!gone) post({ type: 'hello', hidden: document.visibilityState === 'hidden' })
  }
  const beat = () => {
    hello()
    const since = away ? 0 : heard || (role === 'audience' && state === 'waiting' ? opened : 0)
    if (since && Date.now() - since > 6000) {
      heard = 0
      set('lost')
    }
  }
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const m = event.data as LinkMessage | null
    if (!m || typeof m !== 'object' || m.forge !== 1 || m.role !== peer) return
    if (m.type === 'bye') {
      heard = 0
      set('lost')
    } else if (m.type === 'hello') {
      heard = Date.now()
      away = m.hidden === true
      if (state === 'linked') return
      hello()
      set('linked')
    } else if (state === 'linked') onMessage(m)
  }
  beat()
  window.setInterval(beat, 2000)
  window.addEventListener('pagehide', () => {
    gone = true
    post({ type: 'bye' })
  })
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    gone = false
    beat()
  })
  document.addEventListener('visibilitychange', beat)
  return { post, linked: () => state === 'linked' }
}
