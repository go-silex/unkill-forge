import type { Current } from './panel-model'
import {
  type AnchorResult,
  anchoredResults,
  fromGuest,
  type SelectionInput,
  selectionInput,
  slideMessage,
} from './panel-wire'
import { ready } from './wire'

type PanelMessageState = {
  doc: { path: string; revision: number; slides: { index: number; title: string; key?: string }[] } | null
  current: Current | null
  selection: SelectionInput | null
  results: Map<string, AnchorResult>
  byHandle: Map<string, string>
  busy: boolean
}

export function listenToGuest(
  window: Window,
  frame: HTMLIFrameElement,
  origin: string,
  state: PanelMessageState,
  target: HTMLSelectElement,
  highlight: () => void,
  render: () => void,
  syncComposer: () => void,
) {
  window.addEventListener('message', (event) => {
    if (!fromGuest(event, origin, frame.contentWindow)) return
    const m = event.data
    if (m.type === 'ready' && ready(event, origin, frame.contentWindow)) {
      state.doc = { path: event.data.path, revision: event.data.revision, slides: event.data.slides }
      state.current = null
      state.selection = null
      state.results.clear()
      highlight()
    } else if (m.type === 'slide' && state.doc && slideMessage(m)) {
      const declared = state.doc.slides.find((slide) => slide.index === m.index)
      state.current = declared
        ? { index: declared.index, ...(declared.key === undefined ? {} : { key: declared.key }) }
        : null
    } else if (m.type === 'selection' && state.doc) {
      state.selection = selectionInput(m.target)
      if (state.selection && !state.busy) target.value = 'selection'
    } else if (m.type === 'anchored') {
      const results = anchoredResults(m)
      if (!results) return
      for (const item of results) {
        const id = state.byHandle.get(item.handle)
        if (id) state.results.set(id, item)
      }
    } else return
    render()
    syncComposer()
  })
}
