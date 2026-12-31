import { currentAt, detect, emit, go, hashModeOf, payloadSlide, slideMessage } from './guest-detect'
import { clearHighlights, highlight, postSelection } from './guest-highlight'
import type { LoadedRoom, Room } from './guest-types'

// Each load in the frame is decided separately, so only its own answer knows the revision it shows.
function shownRevision(win: Window) {
  const [entry] = (win.performance?.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[]
  const revision = Number(entry?.serverTiming?.find(({ name }) => name === 'forge-revision')?.description)
  return Number.isSafeInteger(revision) && revision > 0 ? revision : null
}

export function startGuest(
  window: Window,
  document: Document,
  MutationObserver: typeof globalThis.MutationObserver,
) {
  if (window.parent === window) return
  const root = document.getElementById('forge-guest') as HTMLElement
  const frame = (document.getElementById('forge-guest-frame') as HTMLTemplateElement).content
    .firstElementChild as HTMLIFrameElement
  const room: Room = {
    frame,
    manageOrigin: root.dataset.manageOrigin as string,
    entryPath: root.dataset.path as string,
    revision: Number(root.dataset.revision),
    classes: (root.dataset.slideClasses || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    prefix: artefactPrefix(frame.src),
    model: null,
    win: null,
    doc: null,
    shown: root.dataset.path as string,
    highlights: new Map(),
    observer: null,
    post(message) {
      window.parent.postMessage(message, room.manageOrigin)
    },
  }
  let cleanup = () => {}
  frame.addEventListener('load', () => {
    cleanup()
    room.model = null
    room.win = null
    room.doc = null
    const win = frame.contentWindow
    const doc = frame.contentDocument
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return
    let active = true
    const listeners = new AbortController()
    cleanup = () => {
      active = false
      listeners.abort()
      room.observer?.disconnect()
      room.observer = null
      room.model?.deck?.close()
    }
    room.win = win
    room.doc = doc
    room.highlights = new Map()
    room.shown = shownPath(win, room) || room.entryPath
    const model = detect(doc, win, room.classes)
    if (model.reveal) model.drivable = true
    else if (!model.deck && model.slides.length) {
      model.hashMode = hashModeOf(win.location.hash, model.slides)
      model.drivable = model.hashMode !== null
    }
    room.model = model
    model.current = currentAt(model, win)
    const postReady = () =>
      room.post({
        forge: 1,
        type: 'ready',
        path: room.shown,
        revision: shownRevision(win) ?? room.revision,
        slides: model.slides.map(payloadSlide),
        anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
        drivable: model.drivable,
        keyed: model.keyed,
        ...(model.current >= 0 ? { current: model.current + 1 } : {}),
        ...(model.deck ? { instant: true } : {}),
      })
    model.deck?.activate((index) => {
      if (!active || room.model !== model) return
      const next = index - 1
      if (next === model.current) return
      model.current = next
      if (next >= 0) room.post(slideMessage(model.slides[next]))
    })
    postReady()
    if (model.current >= 0) room.post(slideMessage(model.slides[model.current]))
    room.post({ forge: 1, type: 'selection', target: null })
    const hashListener = () => {
      if (!active) return
      if (!model.deck && !model.reveal && !model.hashMode) {
        model.hashMode = hashModeOf(win.location.hash, model.slides)
        if (model.hashMode) {
          model.drivable = true
          model.current = currentAt(model, win)
          postReady()
          if (model.current >= 0) room.post(slideMessage(model.slides[model.current]))
          return
        }
      }
      emit(room)
    }
    if (!model.deck) win.addEventListener('hashchange', hashListener, { signal: listeners.signal })
    if (!model.deck && typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(() => {
        if (active) emit(room)
      })
      room.observer.observe(doc.documentElement || doc.body, {
        attributes: true,
        subtree: true,
        attributeFilter: ['class', 'aria-current'],
      })
    }
    if (model.reveal && typeof model.reveal.on === 'function') {
      try {
        model.reveal.on('slidechanged', () => {
          if (active) emit(room)
        })
      } catch {
        /* a deck may omit events */
      }
    }
    let before: {
      anchor: Node | null
      anchorOffset: number
      focus: Node | null
      focusOffset: number
    } | null = null
    let selectionStart: Event | null = null
    let selectionChanged = false
    const sameSelection = (selection: Selection | null) =>
      before &&
      selection &&
      before.anchor === selection.anchorNode &&
      before.anchorOffset === selection.anchorOffset &&
      before.focus === selection.focusNode &&
      before.focusOffset === selection.focusOffset
    doc.addEventListener('selectionchange', () => {
      if (!active) return
      if (before && !selectionChanged && !sameSelection(win.getSelection())) selectionChanged = true
      postSelection(room as LoadedRoom)
    })
    if (model.slides.length) {
      win.addEventListener(
        'pointerdown',
        () => {
          if (!active) return
          const selection = win.getSelection()
          before =
            selection?.isCollapsed === false
              ? {
                  anchor: selection.anchorNode,
                  anchorOffset: selection.anchorOffset,
                  focus: selection.focusNode,
                  focusOffset: selection.focusOffset,
                }
              : null
          selectionStart = null
          selectionChanged = false
        },
        true,
      )
      win.addEventListener(
        'selectstart',
        (event) => {
          if (!active) return
          if (before) selectionStart = event
        },
        true,
      )
      win.addEventListener(
        'click',
        (event) => {
          if (!active) return
          if (!event.detail) return
          const selection = win.getSelection()
          const keptRange =
            event.detail === 1 &&
            !selectionChanged &&
            (!selectionStart || (selectionStart as Event).defaultPrevented) &&
            sameSelection(selection)
          before = null
          if (selection?.isCollapsed !== false || keptRange) return
          event.preventDefault()
          event.stopImmediatePropagation()
        },
        true,
      )
    }
  })
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== room.manageOrigin) return
    const message = event.data as Record<string, unknown>
    if (!message || message.forge !== 1) return
    if (message.type === 'goto') go(room, message)
    else if (message.type === 'focus') room.frame.contentWindow!.focus()
    else if (message.type === 'highlight') highlight(room, message)
    else if (message.type === 'clear') clearHighlights(room, message)
  })
  root.replaceChildren(frame)
}
// A protected opening answers at an address of its own, `/a~…/<slug>/`, for the same document.
const pin = /^\/a~[^/]*\//
function canonicalUrl(href: string) {
  const url = new URL(href)
  url.pathname = url.pathname.replace(pin, '/a/')
  return url
}
function artefactPrefix(src: string) {
  const url = canonicalUrl(src)
  const match = url.pathname.match(/^\/a\/[^/]+\//)
  return match ? url.origin + match[0] : ''
}
function inArtefact(win: Window, prefix: string) {
  try {
    return Boolean(prefix) && canonicalUrl(win.location.href).href.split('#')[0].indexOf(prefix) === 0
  } catch {
    return false
  }
}
function shownPath(win: Window, state: Room) {
  const url = canonicalUrl(win.location.href)
  const entry = canonicalUrl(state.frame.src)
  if (url.origin !== entry.origin) return ''
  if (url.pathname === entry.pathname) return state.entryPath
  if (!state.prefix || url.href.split('#')[0].indexOf(state.prefix) !== 0) return ''
  let path = ''
  try {
    path = url.pathname
      .slice(new URL(state.prefix).pathname.length)
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/')
  } catch {
    return ''
  }
  return validPath(path) ? path : ''
}
function validPath(path: string) {
  if (typeof path !== 'string' || path.length < 1 || path.length > 512) return false
  if (path.charAt(0) === '/' || path.charAt(path.length - 1) === '/') return false
  if (path.indexOf('//') !== -1 || path.startsWith('.') || path.indexOf('/.') !== -1) return false
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i)
    if (code < 32 || code === 92) return false
  }
  return true
}
