import { resolveTarget, selectionTarget } from './guest-anchor'
import { walk } from './guest-detect'
import { isRecord, type LoadedRoom, type Room } from './guest-types'

type HighlightView = Window & {
  CSS?: { highlights?: { delete(name: string): void; set(name: string, value: HighlightInstance): void } }
  Highlight?: new () => HighlightInstance
}
type HighlightInstance = { add(range: Range): void }
function ensureStyle(doc: Document) {
  if (doc.getElementById('forge-guest-highlight')) return
  const style = doc.createElement('style')
  style.id = 'forge-guest-highlight'
  style.textContent =
    '::highlight(forge-guest){background-color:#ffe08a}[data-forge-highlight]{outline:2px solid #e6a700}'
  ;(doc.head || doc.body).appendChild(style)
}
function clearPaint(room: LoadedRoom) {
  const view = room.doc.defaultView as HighlightView | null
  if (view && view.CSS && view.CSS.highlights) view.CSS.highlights.delete('forge-guest')
  for (const el of walk(room.doc.body, (node) => node.getAttribute('data-forge-highlight') !== null))
    el.removeAttribute('data-forge-highlight')
}
function paint(room: LoadedRoom) {
  clearPaint(room)
  const ranges = [...room.highlights.values()]
  if (!ranges.length) return
  const view = room.doc.defaultView as HighlightView | null
  if (view && view.CSS && view.CSS.highlights && typeof view.Highlight === 'function') {
    const highlight = new view.Highlight()
    for (const range of ranges) highlight.add(range)
    view.CSS.highlights.set('forge-guest', highlight)
    ensureStyle(room.doc)
    return
  }
  for (const range of ranges) {
    const el =
      range.startContainer.nodeType === 1
        ? (range.startContainer as Element)
        : range.startContainer.parentElement
    if (el) el.setAttribute('data-forge-highlight', '')
  }
  ensureStyle(room.doc)
}
export function highlight(room: Room, message: Record<string, unknown>) {
  if (!room.doc || !Array.isArray(message.anchors) || message.anchors.length > 2000) return
  const loaded = room as LoadedRoom
  const results: Array<{ handle: string; state: string; index?: number }> = []
  for (const item of message.anchors) {
    if (!item || typeof item.handle !== 'string' || item.handle.length < 1 || item.handle.length > 200)
      continue
    let serial = 0
    try {
      serial = JSON.stringify(item.target).length
    } catch {
      serial = 4097
    }
    if (!isRecord(item.target) || serial > 4096) {
      room.highlights.delete(item.handle)
      results.push({ handle: item.handle, state: 'orphaned' })
      continue
    }
    const resolved = resolveTarget(loaded, item.target, item.origin)
    const result: { handle: string; state: string; index?: number } = {
      handle: item.handle,
      state: resolved.state,
    }
    if (resolved.state === 'anchored' && resolved.index) result.index = resolved.index
    results.push(result)
    if (resolved.state === 'anchored' && resolved.range) room.highlights.set(item.handle, resolved.range)
    else room.highlights.delete(item.handle)
  }
  paint(loaded)
  if (typeof message.focus === 'string') {
    const focus = room.highlights.get(message.focus)
    const node =
      focus &&
      (focus.startContainer.nodeType === 1
        ? (focus.startContainer as Element)
        : focus.startContainer.parentElement)
    if (node && node.scrollIntoView) {
      node.scrollIntoView({ block: 'start', inline: 'nearest' })
      // A passage deep in a tall block stays below its start: bring the range itself into view.
      const box = typeof focus.getBoundingClientRect === 'function' ? focus.getBoundingClientRect() : null
      const height = loaded.win.innerHeight
      if (box && height && (box.top < 0 || box.bottom > height)) loaded.win.scrollBy(0, box.top - height / 4)
    }
  }
  room.post({ forge: 1, type: 'anchored', results })
}
export function clearHighlights(room: Room, message: Record<string, unknown>) {
  if (!room.doc) return
  if (message.handles === undefined) room.highlights.clear()
  else if (!Array.isArray(message.handles) || message.handles.length > 2000) return
  else for (const handle of message.handles) if (typeof handle === 'string') room.highlights.delete(handle)
  paint(room as LoadedRoom)
}
export function postSelection(room: LoadedRoom) {
  let target = null
  const selection = room.win.getSelection && room.win.getSelection()
  if (selection && !selection.isCollapsed && selection.rangeCount)
    target = selectionTarget(room, selection.getRangeAt(0))
  room.post({ forge: 1, type: 'selection', target })
}
