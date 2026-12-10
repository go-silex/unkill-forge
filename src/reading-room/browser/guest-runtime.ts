import {
  currentAt,
  detect,
  emit,
  go,
  hashIndex,
  hashModeOf,
  markerAt,
  payloadSlide,
  probeMode,
  slideMessage,
} from './guest-detect'
import { clearHighlights, highlight, postSelection } from './guest-highlight'
import type { LoadedRoom, Room } from './guest-types'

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
  frame.addEventListener('load', async () => {
    const win = frame.contentWindow
    const doc = frame.contentDocument
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return
    if (room.observer) room.observer.disconnect()
    room.win = win
    room.doc = doc
    room.highlights = new Map()
    room.shown = shownPath(win, room) || room.entryPath
    const model = detect(doc, win, room.classes)
    if (model.reveal) model.drivable = true
    else if (model.slides.length) {
      const marked = markerAt(model)
      const hashed = hashIndex(win.location.hash, model.slides)
      if (marked < 0 && hashed >= 0) {
        model.drivable = true
        model.hashMode = hashModeOf(win.location.hash, model.slides)
      } else {
        const mode = await probeMode(model, win)
        model.drivable = mode !== null
        model.hashMode = mode
      }
    }
    room.model = model
    room.post({
      forge: 1,
      type: 'ready',
      path: room.shown,
      revision: room.revision,
      slides: model.slides.map(payloadSlide),
      anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
      drivable: model.drivable,
      keyed: model.keyed,
    })
    model.current = currentAt(model, win)
    if (model.current >= 0) room.post(slideMessage(model.slides[model.current]))
    room.post({ forge: 1, type: 'selection', target: null })
    win.addEventListener('hashchange', () => emit(room))
    if (typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(() => emit(room))
      room.observer.observe(doc.documentElement || doc.body, {
        attributes: true,
        subtree: true,
        attributeFilter: ['class', 'aria-current'],
      })
    }
    if (model.reveal && typeof model.reveal.on === 'function') {
      try {
        model.reveal.on('slidechanged', () => emit(room))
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
      if (before && !selectionChanged && !sameSelection(win.getSelection())) selectionChanged = true
      postSelection(room as LoadedRoom)
    })
    if (model.slides.length) {
      win.addEventListener(
        'pointerdown',
        () => {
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
          if (before) selectionStart = event
        },
        true,
      )
      win.addEventListener(
        'click',
        (event) => {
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
    else if (message.type === 'highlight') highlight(room, message)
    else if (message.type === 'clear') clearHighlights(room, message)
  })
  root.replaceChildren(frame)
}
function artefactPrefix(src: string) {
  const url = new URL(src)
  const match = url.pathname.match(/^\/a\/[^/]+\//)
  return match ? url.origin + match[0] : ''
}
function inArtefact(win: Window, prefix: string) {
  try {
    return Boolean(prefix) && win.location.href.split('#')[0].indexOf(prefix) === 0
  } catch {
    return false
  }
}
function shownPath(win: Window, state: Room) {
  const url = new URL(win.location.href)
  const entry = new URL(state.frame.src)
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
