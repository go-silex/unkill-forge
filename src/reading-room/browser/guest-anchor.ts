import { collapse, walk } from './guest-detect'
import { boundaryIndex, findExact, flatten } from './guest-quote'
import { isRecord, type LoadedRoom, type Model, type QuoteTarget, type Resolution } from './guest-types'

function ident(id: string) {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id)
}
function idAncestor(el: Element) {
  let node = el.parentElement
  while (node) {
    if (node.id && ident(node.id)) return node
    node = node.parentElement
  }
  return null
}
function nthOfType(el: Element) {
  const tag = el.tagName.toLowerCase()
  const siblings = [...(el.parentElement as Element).children].filter((child) => child.tagName === el.tagName)
  return tag + ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')'
}
function cssPath(el: Element) {
  const stop = idAncestor(el) || el.ownerDocument.body
  if (!stop || el === stop) return stop && stop.id ? '#' + stop.id : 'body'
  const parts: string[] = []
  let node: Element | null = el
  while (node && node !== stop) {
    parts.push(nthOfType(node))
    node = node.parentElement
  }
  parts.push(stop.id ? '#' + stop.id : 'body')
  return parts.reverse().join(' > ')
}
function matchSimple(doc: Document, selector: string) {
  let current: Element | null = null
  for (const part of selector.split(' > ')) {
    if (part === 'body') {
      current = doc.body
      continue
    }
    if (part.charAt(0) === '#') {
      current = walk(doc.body, (el) => el.id === part.slice(1))[0] || null
      continue
    }
    const match = /^([a-z0-9]+):nth-of-type\((\d+)\)$/.exec(part)
    if (!match || !current) return null
    const siblings: Element[] = [...current.children].filter(
      (child) => child.tagName.toLowerCase() === match[1],
    )
    current = siblings[Number(match[2]) - 1] || null
    if (!current) return null
  }
  return current
}
function findElement(doc: Document, selector: string, scope: Element | null) {
  let found: Element | null = null
  try {
    found = doc.querySelector(selector)
  } catch {
    found = null
  }
  if (!found) found = matchSimple(doc, selector)
  if (!found || !scope) return found
  return found === scope || scope.contains(found) ? found : null
}
function holder(range: Range) {
  let node: Node | null = range.commonAncestorContainer
  if (node && node.nodeType === 3) node = node.parentElement
  while (
    node &&
    node.nodeType === 1 &&
    (!node.contains(range.startContainer) || !node.contains(range.endContainer))
  )
    node = node.parentElement
  return node && node.nodeType === 1 ? (node as Element) : null
}
function edgeText(range: Range, before: boolean, stop: Element | null) {
  if (!stop) return ''
  const node = before ? range.startContainer : range.endContainer
  if (!node || (node !== stop && !stop.contains(node))) return ''
  const map = flatten(stop)
  const at = before
    ? boundaryIndex(map, range.startContainer, range.startOffset)
    : boundaryIndex(map, range.endContainer, range.endOffset)
  if (at < 0) return ''
  // Never cut a surrogate pair: comment targets must be well-formed Unicode.
  return before
    ? map.collapsed.slice(Math.max(0, at - 32), at).replace(/^[\uDC00-\uDFFF]/, '')
    : map.collapsed.slice(at, at + 32).replace(/[\uD800-\uDBFF]$/, '')
}
export function selectionTarget(room: LoadedRoom, range: Range) {
  const raw = range.toString()
  if (!raw || raw.length > 1000) return null
  const exact = collapse(raw)
  if (!exact || exact.length > 1000) return null
  const target: QuoteTarget = { path: room.shown, quote: { type: 'TextQuoteSelector', exact } }
  const start = range.startContainer
  const host = start && start.nodeType === 1 ? start : start && start.parentElement
  const slide = host && room.model.slides.find((item) => item.el.contains(host))
  const el = holder(range)
  // A page's id ancestor, which also starts `element`, plays the slide's part for context.
  const root = room.model.kind === 'page' && el ? idAncestor(el) : null
  const stop = slide ? slide.el : root || room.doc.body
  const prefix = edgeText(range, true, stop)
  const suffix = edgeText(range, false, stop)
  if (prefix && collapse(prefix)) target.quote.prefix = prefix
  if (suffix && collapse(suffix)) target.quote.suffix = suffix
  if (slide) {
    target.slide = { index: slide.index }
    if (slide.key) target.slide.key = slide.key
  }
  if (el) target.element = { type: 'CssSelector', value: cssPath(el) }
  return target
}
function slideAt(model: Model, index: unknown) {
  return Number.isSafeInteger(index) && (index as number) >= 1 && (index as number) <= model.slides.length
    ? model.slides[(index as number) - 1]
    : null
}
function slideOf(model: Model, el: Node | null) {
  const hit = el && model.slides.find((item) => item.el === el || item.el.contains(el))
  return hit ? hit.index : undefined
}
function elementRange(doc: Document, el: Element) {
  const range = doc.createRange()
  range.selectNodeContents(el)
  return range
}
export function resolveTarget(room: LoadedRoom, target: unknown): Resolution {
  if (!isRecord(target)) return { state: 'orphaned' }
  if (typeof target.path === 'string' && target.path !== room.shown) return { state: 'elsewhere' }
  if (target.path === undefined && room.shown !== room.entryPath) return { state: 'elsewhere' }
  const model = room.model
  const doc = room.doc
  let scope: Element = doc.body
  let slide = null
  const layer = isRecord(target.slide) ? target.slide : null
  if (layer && model.kind === 'deck') {
    const useKey = model.keyed && typeof layer.key === 'string' && layer.key.length > 0
    slide = useKey ? model.slides.find((item) => item.key === layer.key) || null : slideAt(model, layer.index)
    if (slide) scope = slide.el
  }
  const selector =
    isRecord(target.element) &&
    target.element.type === 'CssSelector' &&
    typeof target.element.value === 'string'
      ? target.element.value
      : ''
  const element = selector ? findElement(doc, selector, scope) : null
  if (element) scope = element
  const quote = isRecord(target.quote) && typeof target.quote.exact === 'string' ? target.quote : null
  if (quote) {
    const exact = collapse(quote.exact as string)
    if (!exact) return { state: 'orphaned' }
    const prefix = typeof quote.prefix === 'string' ? quote.prefix : ''
    const suffix = typeof quote.suffix === 'string' ? quote.suffix : ''
    // On a page, the id ancestor that starts `element` bounds the search and the context, as a slide does.
    const root =
      model.kind === 'page' && selector.charAt(0) === '#'
        ? findElement(doc, selector.split(' > ')[0], null)
        : undefined
    if (root === null) return { state: 'orphaned' }
    let range: Range | null
    if (root) {
      range = findExact(doc, element || root, exact, prefix, suffix, 'scope', root)
      if (!range && element) range = findExact(doc, root, exact, prefix, suffix, 'document', root)
    } else {
      const designRoot = slide ? slide.el : doc.body
      range = findExact(doc, scope, exact, prefix, suffix, 'scope', designRoot)
      if (!range && scope !== doc.body)
        range = findExact(doc, doc.body, exact, prefix, suffix, 'document', doc.body)
    }
    if (!range) return { state: 'orphaned' }
    const host =
      range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
    return { state: 'anchored', range, index: slideOf(model, host) }
  }
  if (selector) {
    if (!element) return { state: 'orphaned' }
    return { state: 'anchored', range: elementRange(doc, element), index: slideOf(model, element) }
  }
  if (layer) {
    if (!slide) return { state: 'orphaned' }
    return { state: 'anchored', range: elementRange(doc, slide.el), index: slide.index }
  }
  return { state: 'anchored' }
}
