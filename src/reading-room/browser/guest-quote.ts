import { collapse, contextAgrees } from '../quote-text'

type Point = { node: Node; offset: number }
type TextMap = { root: Element; collapsed: string; points: Point[] }
function textNodes(root: Element) {
  const nodes: Node[] = []
  const step = (node: Node) => {
    if (!node) return
    if (node.nodeType === 3) {
      nodes.push(node)
      return
    }
    if (node.nodeType !== 1) return
    const tag = (node as Element).tagName
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return
    for (const child of node.childNodes) step(child)
  }
  step(root)
  return nodes
}
export function flatten(root: Element): TextMap {
  const nodes = textNodes(root)
  let collapsed = ''
  const points: Point[] = []
  let pending: Point | null = null
  for (const node of nodes) {
    const value = node.nodeValue || ''
    for (let i = 0; i < value.length; i++) {
      if (/\s/.test(value[i])) {
        if (collapsed && !pending) pending = { node, offset: i }
        continue
      }
      if (pending) {
        collapsed += ' '
        points.push(pending)
        pending = null
      }
      collapsed += value[i]
      points.push({ node, offset: i })
    }
  }
  const last = nodes[nodes.length - 1]
  points.push(last ? { node: last, offset: (last.nodeValue || '').length } : { node: root, offset: 0 })
  return { root, collapsed, points }
}
export function boundaryIndex(map: TextMap, node: Node, offset: number) {
  if (!node || !map.root.contains(node)) return -1
  const boundary = map.root.ownerDocument.createRange()
  boundary.setStart(node, offset)
  boundary.setEnd(node, offset)
  let low = 0
  let high = map.collapsed.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const point = map.points[mid]
    if (boundary.comparePoint(point.node, point.offset) < 0) low = mid + 1
    else high = mid
  }
  return low
}
function rangeFrom(doc: Document, map: TextMap, start: number, end: number) {
  const from = map.points[start]
  const to = map.points[end]
  if (!from || !to) return null
  const range = doc.createRange()
  range.setStart(from.node, from.offset)
  range.setEnd(to.node, to.offset)
  if (collapse(range.toString()) !== map.collapsed.slice(start, end)) return null
  return range
}
function rangeDesignated(map: TextMap, range: Range, prefix: string, suffix: string) {
  if (!prefix && !suffix) return true
  const startAt = boundaryIndex(map, range.startContainer, range.startOffset)
  const endAt = boundaryIndex(map, range.endContainer, range.endOffset)
  if (startAt < 0 || endAt < 0) return false
  return contextAgrees(map.collapsed, startAt, endAt, prefix, suffix)
}
export function findExact(
  doc: Document,
  root: Element,
  exact: string,
  prefix: string,
  suffix: string,
  designRoot: Element,
) {
  const map = flatten(root)
  const design = flatten(designRoot || root)
  const hits: Array<{ range: Range; designated: boolean }> = []
  let from = 0
  while (from <= map.collapsed.length) {
    const at = map.collapsed.indexOf(exact, from)
    if (at < 0) break
    from = at + 1
    const range = rangeFrom(doc, map, at, at + exact.length)
    if (!range) continue
    hits.push({ range, designated: rangeDesignated(design, range, prefix, suffix) })
  }
  // Without a context every hit is designated.
  const chosen = hits.filter((hit) => hit.designated)
  return chosen.length === 1 ? chosen[0].range : null
}
