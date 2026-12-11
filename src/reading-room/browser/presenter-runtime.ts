import { presenterLink } from './presenter-link'
import {
  audienceDisplay,
  type Item,
  type Notes,
  navigationKey,
  navigationTarget,
  type PresenterState,
  sendNavigation,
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
  next.inert = true
  const view: Record<string, HTMLElement> = {}
  for (const name of viewNames) view[name] = document.getElementById('forge-presenter-' + name) as HTMLElement
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const state: PresenterState = {
    model: null,
    nextModel: null,
    currentReady: false,
    index: 0,
    followed: 0,
    seq: 0,
    shown: 0,
    nextShown: 0,
    audience: 0,
    currentReloaded: 0,
    nextReloaded: 0,
    viewport: { width: 1280, height: 720 },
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
  const place = () => {
    const model = state.model
    const nextModel = state.nextModel
    const index = state.index
    if (model && state.currentReady && drivable() && items()[index - 1] && state.shown !== index) {
      sendNavigation(current, model, index, readOrigin)
      state.shown = index
    }
    const following = Boolean(
      model &&
        state.currentReady &&
        drivable() &&
        index &&
        index < items().length &&
        nextModel?.revision === model.revision &&
        nextModel.path === model.path &&
        (model.slides.length
          ? nextModel.drivable && nextModel.slides.length > index
          : nextModel.anchors.length > index),
    )
    view['next-box'].hidden = !following
    if (following && nextModel && state.nextShown !== index + 1) {
      sendNavigation(next, nextModel, index + 1, readOrigin, true)
      state.nextShown = index + 1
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
    const index = drivable() ? state.index : state.followed
    const item = list[index - 1]
    view.position.textContent = item
      ? fill((state.model!.slides.length ? text.slide : text.section)!, {
          index,
          total: list.length,
        }) + (item.title ? ' · ' + item.title : '')
      : index && drivable() && text.targetUnavailable
        ? fill(text.targetUnavailable, { index })
        : (text.unknown ?? null)
    view.hint.hidden = !state.model || drivable()
    const revision = displayed()
    let warning = ''
    if (state.model && revision !== state.model.revision)
      warning = fill(text.revisionMismatch!, { preview: state.model.revision, audience: revision })
    loadNotes(revision)
    const notes = state.notes.get(revision)
    if (notes && view['slide-notes']) {
      const key = item?.key ?? index
      const note = item && !warning ? notes.slides.find((entry) => entry.key === key) : null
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
  const sync = () => {
    if (link.linked() && state.seq) link.post({ type: 'goto', seq: state.seq, index: state.index })
  }
  const setTarget = (index: number) => {
    state.index = index
    state.seq++
  }
  const navigate = (target: number) => {
    if (!drivable()) return
    const index = Math.min(Math.max(target, 1), items().length)
    if (index === state.index) return
    if (!state.started) state.started = Date.now()
    setTarget(index)
    place()
    sync()
    render()
  }
  const refreshPreviews = () => {
    const newest = Math.max(state.audience, state.model?.revision ?? 0, state.nextModel?.revision ?? 0)
    if (state.model && state.model.revision < newest && state.currentReloaded < newest) {
      state.currentReloaded = newest
      state.currentReady = false
      // biome-ignore lint/correctness/noSelfAssign: The src setter reloads the iframe.
      current.src = current.src
    }
    if (state.nextModel && state.nextModel.revision < newest && state.nextReloaded < newest) {
      state.nextReloaded = newest
      // biome-ignore lint/correctness/noSelfAssign: The src setter reloads the iframe.
      next.src = next.src
    }
  }
  const press = (key: string) => {
    const target = navigationTarget(key, state.index, items().length)
    if (target !== undefined) navigate(target)
  }
  const link = presenterLink(
    window,
    document,
    id,
    'console',
    (linkState) => {
      view.link.textContent = text[linkState] ?? null
      view.link.dataset.state = linkState
      if (linkState === 'linked') sync()
      else state.audience = 0
      render()
    },
    (m) => {
      if (m.type === 'key' && typeof m.key === 'string') return press(m.key)
      if (!audienceDisplay(m)) return
      if (m.viewport.width !== state.viewport.width || m.viewport.height !== state.viewport.height) {
        state.viewport = m.viewport
        resize()
      }
      state.audience = m.revision
      refreshPreviews()
      // A reopened audience may not have received the earlier hello or goto.
      sync()
      place()
      render()
    },
  )
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (ready(event, readOrigin, current.contentWindow)) {
      const m = event.data
      state.model = m
      state.currentReady = true
      state.followed = m.current ?? 0
      state.shown = m.slides.length || state.seq ? (m.current ?? 0) : 1
      current.inert = m.drivable && m.slides.length > 0
      if (!state.seq && drivable()) {
        if (m.slides.length) setTarget(m.current ?? 1)
        else state.index = 1 // Opening a page at the top is not an explicit anchor navigation.
      }
      refreshPreviews()
      place()
      sync()
      render()
    } else if (ready(event, readOrigin, next.contentWindow)) {
      state.nextModel = event.data
      state.nextShown = 0
      refreshPreviews()
      place()
    } else if (
      state.currentReady &&
      !drivable() &&
      slide(event, readOrigin, current.contentWindow) &&
      event.data.index <= items().length
    ) {
      if (state.followed && event.data.index !== state.followed && !state.started) state.started = Date.now()
      state.followed = event.data.index
      render()
    }
  })
  document.addEventListener('keydown', (event) => {
    if (!navigationKey(event)) return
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
