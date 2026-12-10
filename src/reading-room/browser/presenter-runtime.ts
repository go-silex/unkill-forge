import { presenterLink } from './presenter-link'
import {
  type Item,
  type Notes,
  type Position,
  type PresenterState,
  position,
  viewNames,
} from './presenter-model'
import { ready, slide } from './wire'

export function startPresenter(
  window: Window,
  document: Document,
  fetch: typeof globalThis.fetch,
  ResizeObserver: typeof globalThis.ResizeObserver,
) {
  const root = document.getElementById('forge-presenter') as HTMLElement
  const text = root.dataset
  const current = document.getElementById('forge-room-guest') as HTMLIFrameElement
  const next = document.getElementById('forge-presenter-next') as HTMLIFrameElement
  const readOrigin = new URL(current.src).origin
  const view: Record<string, HTMLElement> = {}
  for (const name of viewNames) view[name] = document.getElementById('forge-presenter-' + name) as HTMLElement
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const state: PresenterState = {
    model: null,
    nextReady: false,
    index: 0,
    key: undefined,
    shown: 0,
    nextShown: 0,
    audience: 0,
    reloaded: 0,
    viewport: { width: 1280, height: 720 },
    settle: 0,
    held: null,
    hold: 0,
    started: 0,
    notes: new Map(),
  }
  const fill = (template: string, values: Record<string, number>) =>
    template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
  const items = (): Item[] =>
    state.model ? (state.model.slides.length ? state.model.slides : state.model.anchors) : []
  const drivable = () =>
    Boolean(state.model) &&
    (state.model!.slides.length ? state.model!.drivable : state.model!.anchors.length > 0)
  const command = (frame: HTMLIFrameElement, index: number) => {
    const item = items()[index - 1]
    if (!item || !frame.contentWindow) return
    const message = state.model!.slides.length
      ? { forge: 1, type: 'goto', index }
      : { forge: 1, type: 'goto', anchor: item.id }
    frame.contentWindow.postMessage(message, readOrigin)
  }
  const place = () => {
    if (!state.model) return
    if (drivable() && state.index && state.shown !== state.index) {
      command(current, state.index)
      state.shown = state.index
    }
    const following = Boolean(drivable() && state.index < items().length)
    view['next-box'].hidden = !following
    if (following && state.nextReady && state.nextShown !== state.index + 1) {
      command(next, state.index + 1)
      state.nextShown = state.index + 1
    }
  }
  const resize = () => {
    const { width, height } = state.viewport
    for (const frame of [current, next]) {
      frame.parentElement!.style.aspectRatio = width + ' / ' + height
      frame.style.width = width + 'px'
      frame.style.height = height + 'px'
    }
    fit()
  }
  const fit = () => {
    for (const frame of [current, next])
      frame.style.transform = 'scale(' + frame.parentElement!.clientWidth / state.viewport.width + ')'
  }
  const displayed = () =>
    link.linked() && state.audience ? state.audience : state.model ? state.model.revision : 0
  const loadNotes = (revision: number) => {
    if (!text.notes || !revision || state.notes.has(revision)) return
    state.notes.set(revision, null)
    fetch(text.notes + '?revision=' + revision, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then((response) =>
        response.ok ? response.json() : Promise.reject(new Error(String(response.status))),
      )
      .then((notes: Notes) => {
        state.notes.set(revision, notes)
        render()
      })
      .catch(() => {
        state.notes.delete(revision)
        if (!view['slide-notes'] || revision !== displayed()) return
        view['slide-notes'].textContent = text.unavailable ?? null
        view['global-notes'].textContent = ''
      })
  }
  const showNotes = (box: HTMLElement, html: string | null | undefined, empty: string | undefined) => {
    if (html) box.innerHTML = html
    else box.textContent = empty ?? null
  }
  const render = () => {
    const list = items()
    const item = list[state.index - 1]
    view.position.textContent = item
      ? fill((state.model!.slides.length ? text.slide : text.section)!, {
          index: state.index,
          total: list.length,
        }) + (item.title ? ' · ' + item.title : '')
      : (text.unknown ?? null)
    view.hint.hidden = !state.model || drivable()
    const revision = displayed()
    let warning = ''
    if (state.model && revision !== state.model.revision)
      warning = fill(text.revisionMismatch!, { preview: state.model.revision, audience: revision })
    loadNotes(revision)
    const notes = state.notes.get(revision)
    if (notes && view['slide-notes']) {
      const note = state.index
        ? notes.slides.find((entry) => entry.key === (state.key === undefined ? state.index : state.key))
        : null
      showNotes(view['slide-notes'], note && note.html, text.noSlideNotes)
      showNotes(view['global-notes'], notes.global, text.noGlobalNotes)
      const keys = new Set(list.map((entry, index) => (state.model!.keyed ? entry.key : index + 1)))
      if (
        !warning &&
        state.model &&
        notes.slides.length &&
        (notes.slides.length !== list.length || notes.slides.some((entry) => !keys.has(entry.key)))
      )
        warning = fill(text.mismatch!, { slides: list.length, notes: notes.slides.length })
    } else if (view['slide-notes'] && notes === null) {
      view['slide-notes'].textContent = text.loading ?? null
      view['global-notes'].textContent = ''
    }
    view.warning.textContent = warning
    view.warning.hidden = !warning
  }
  const move = (index: number, key: string | undefined, timed: boolean) => {
    if (index === state.index && key === state.key) return
    if (timed && !state.started) state.started = Date.now()
    state.index = index
    state.key = key
    place()
    render()
  }
  const goto = (index: number) => {
    link.post({ type: 'goto', index })
    state.settle = Date.now() + 500
  }
  const navigate = (target: number) => {
    const list = items()
    if (!list.length || !drivable()) return
    const index = Math.min(Math.max(target, 1), list.length)
    if (index === state.index) return
    if (link.linked()) goto(index)
    move(index, list[index - 1].key, true)
  }
  const apply = (m: Position) => {
    if (m.viewport.width !== state.viewport.width || m.viewport.height !== state.viewport.height) {
      state.viewport = m.viewport
      resize()
    }
    state.audience = m.revision
    if (state.model && state.model.revision < m.revision && state.reloaded !== m.revision) {
      state.reloaded = m.revision
      state.nextReady = false
      // biome-ignore lint/correctness/noSelfAssign: The src setter reloads the iframe.
      for (const frame of [current, next]) frame.src = frame.src
    }
    if (m.index) move(m.index, m.key, state.index !== 0)
    else render()
  }
  const release = () => {
    const wait = state.settle - Date.now()
    state.hold = wait > 0 ? window.setTimeout(release, wait) : 0
    if (state.hold || !state.held) return
    const m = state.held
    state.held = null
    apply(m)
  }
  const link = presenterLink(
    window,
    document,
    id,
    'console',
    (linkState) => {
      view.link.textContent = text[linkState] ?? null
      view.link.dataset.state = linkState
      render()
    },
    (m) => {
      if (m.type === 'key' && typeof m.key === 'string' && steps.has(m.key)) return press(m.key)
      if (!position(m)) return
      const copy = {
        index: m.index,
        key: m.key,
        revision: m.revision,
        viewport: { width: m.viewport.width, height: m.viewport.height },
      }
      if (!copy.index && state.index && drivable()) goto(state.index)
      if (Date.now() >= state.settle) apply(copy)
      else {
        state.held = copy
        if (!state.hold) release()
      }
    },
  )
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (ready(event, readOrigin, current.contentWindow)) {
      const m = event.data
      state.model = {
        revision: m.revision,
        slides: m.slides,
        anchors: m.anchors,
        drivable: m.drivable,
        keyed: m.keyed,
      }
      state.shown = 0
      if (!link.linked()) {
        state.index = m.slides.length || !m.anchors.length ? 0 : 1
        state.key = undefined
        state.shown = state.index
      }
      place()
      render()
    } else if (ready(event, readOrigin, next.contentWindow)) {
      state.nextReady = true
      state.nextShown = 0
      place()
    } else if (slide(event, readOrigin, current.contentWindow)) {
      state.shown = event.data.index
      if (!link.linked()) move(event.data.index, event.data.key, state.index !== 0)
      else place()
    }
  })
  const steps = new Map([
    ['ArrowRight', 1],
    ['ArrowDown', 1],
    ['PageDown', 1],
    [' ', 1],
    ['ArrowLeft', -1],
    ['ArrowUp', -1],
    ['PageUp', -1],
    ['Home', 0],
    ['End', 0],
  ])
  const press = (key: string) =>
    navigate(key === 'Home' ? 1 : key === 'End' ? items().length : state.index + steps.get(key)!)
  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || !steps.has(event.key))
      return
    event.preventDefault()
    press(event.key)
  })
  document
    .getElementById('forge-presenter-previous')!
    .addEventListener('click', () => navigate(state.index - 1))
  document
    .getElementById('forge-presenter-next-slide')!
    .addEventListener('click', () => navigate(state.index + 1))
  document.getElementById('forge-presenter-reset')!.addEventListener('click', () => {
    state.started = 0
    view.timer.textContent = '0:00'
  })
  let audience: Window | null = null
  document.getElementById('forge-presenter-open')!.addEventListener('click', () => {
    if (audience && !audience.closed) audience.focus()
    else audience = window.open(text.audience + '#' + id, text.window, 'popup,width=1280,height=720')
  })
  const two = (value: number) => String(value).padStart(2, '0')
  const tick = () => {
    view.clock.textContent = new Date().toLocaleTimeString(document.documentElement.lang, {
      hour: '2-digit',
      minute: '2-digit',
    })
    const seconds = state.started ? Math.floor((Date.now() - state.started) / 1000) : 0
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor(seconds / 60) % 60
    view.timer.textContent = (hours ? hours + ':' + two(minutes) : minutes) + ':' + two(seconds % 60)
  }
  tick()
  window.setInterval(tick, 500)
  resize()
  new ResizeObserver(fit).observe(current.parentElement!)
  new ResizeObserver(fit).observe(next.parentElement!)
  render()
}
