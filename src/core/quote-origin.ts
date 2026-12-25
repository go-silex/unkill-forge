import { collapse, contextAgrees, type QuoteOrigin, stableId } from '../reading-room/quote-text'
import { decodeText } from './character-references'
import type { StoredCommentTarget } from './comment-input'

type Node = {
  parent: Node | null
  tag: string
  id: string
  // Below the body, which is 0.
  depth: number
  // Position among the siblings with the same tag.
  nth: number
  hidden: boolean
  counts?: Map<string, number>
}
type Passage = { holder: Node; below: number }
export type QuotedText = { text: string; starts: number[]; nodes: Node[]; nested: boolean }

const maxElements = 300_000
// Browsers stop nesting at 512 elements.
const maxDepth = 512
const maxCopies = 10_000
const hiddenTags = new Set(['script', 'style', 'noscript', 'template'])
const voidTags =
  /^(?:area|base|basefont|bgsound|br|col|embed|frame|hr|img|input|keygen|link|meta|param|source|track|wbr)$/
// These hold text up to their end tag, never elements.
const textTags = /^(?:script|style|noscript|textarea|title|iframe|xmp|noembed|noframes)$/
// A browser closes an open paragraph before each of these.
const closesParagraph =
  /^(?:address|article|aside|blockquote|center|details|dialog|dir|div|dl|dd|dt|li|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|main|menu|nav|ol|p|pre|search|section|summary|table|ul)$/

function within(node: Node | null, match: (node: Node) => boolean) {
  for (let at = node; at; at = at.parent) if (match(at)) return at
  return null
}

function idIn(attributes: string) {
  if (!/id\s*=/i.test(attributes)) return ''
  for (const [, name, double, single, bare] of attributes.matchAll(
    /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g,
  ))
    if (name.toLowerCase() === 'id') return double ?? single ?? bare ?? ''
  return ''
}

// The text of a stored HTML document as the guest flattens it, with the element of each run. Null
// when what a browser would show is uncertain. Scripts do not run, so their text is absent. A page of
// comments may read many documents: HTMLRewriter calls back per node, about 70 times slower.
export function quotedText(html: string): QuotedText | null {
  const token =
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?][^>]*>|<\/([a-z][^\s/>]*)[^>]*>|<([a-z][^\s/>]*)((?:[^"'>]|"[^"]*"|'[^']*')*)>|[^<]+|<(?![a-z/!?])/giy
  const body: Node = { parent: null, tag: 'body', id: '', depth: 0, nth: 1, hidden: false }
  const open = [body]
  const starts: number[] = []
  const nodes: Node[] = []
  const runs: string[] = []
  let length = 0
  let elements = 0
  let space = false
  let nested = true

  function addText(value: string, node: Node) {
    const words = value.replace(/\s+/g, ' ')
    const run = words.trim()
    const spaced = length > 0 && (space || words.startsWith(' '))
    space = run ? words.endsWith(' ') : spaced
    if (!run) return
    starts.push(length)
    nodes.push(node)
    runs.push(spaced ? ` ${run}` : run)
    length += run.length + (spaced ? 1 : 0)
  }
  function close(tag: string) {
    const at = open.findLastIndex((node) => node.tag === tag)
    if (at !== open.length - 1) nested = false
    if (at > 0) open.length = at
  }

  while (token.lastIndex < html.length) {
    const match = token.exec(html)
    // Markup this scan does not follow.
    if (!match) return null
    const parent = open[open.length - 1]
    const ended = match[1]?.toLowerCase()
    const tag = match[2]?.toLowerCase()
    if (/^(?:html|head|body)$/.test(ended ?? tag ?? '')) {
      if (tag === 'body') body.id = idIn(match[3])
      continue
    }
    if (ended !== undefined) {
      close(ended)
      continue
    }
    if (tag === undefined) {
      if (parent.hidden || /^<./.test(match[0])) continue
      const value = decodeText(match[0])
      if (value === null) return null
      addText(value, parent)
      continue
    }
    if (tag === 'plaintext' || ++elements > maxElements || parent.depth >= maxDepth) return null
    if (closesParagraph.test(tag) && within(parent, (node) => node.tag === 'p')) nested = false
    parent.counts ??= new Map()
    const nth = (parent.counts.get(tag) ?? 0) + 1
    parent.counts.set(tag, nth)
    const foreign = within(parent, (node) => node.tag === 'svg' || node.tag === 'math') !== null
    if (voidTags.test(tag) || (match[3].endsWith('/') && (foreign || tag === 'svg' || tag === 'math')))
      continue
    const node: Node = {
      parent,
      tag,
      id: idIn(match[3]),
      depth: parent.depth + 1,
      nth,
      hidden: parent.hidden || hiddenTags.has(tag) || (tag === 'title' && !foreign),
    }
    if (foreign || !textTags.test(tag)) {
      open.push(node)
      continue
    }
    const end = new RegExp(`</${tag}(?=[\\s/>])[^>]*>`, 'gi')
    end.lastIndex = token.lastIndex
    const closing = end.exec(html)
    if (!closing) return null
    if (!node.hidden) {
      const source = html.slice(token.lastIndex, closing.index)
      const value = tag === 'textarea' ? decodeText(source) : source
      if (value === null) return null
      addText(value, node)
    }
    token.lastIndex = end.lastIndex
  }
  return { text: runs.join(''), starts, nodes, nested: nested && open.length === 1 }
}

function shared(a: Node, b: Node) {
  let [left, right] = [a, b]
  while (left !== right) {
    if (left.depth >= right.depth) left = left.parent as Node
    else right = right.parent as Node
  }
  return left
}

function holderOf({ starts, nodes }: QuotedText, start: number, end: number) {
  let low = 0
  let high = starts.length
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (starts[middle] <= start) low = middle
    else high = middle
  }
  let holder = nodes[low]
  for (let at = low + 1; at < starts.length && starts[at] < end; at++) holder = shared(holder, nodes[at])
  return holder
}

// Whether the guest stores this CSS path, split on ' > ', for this element.
function hasPath(node: Node, parts: string[]) {
  let at = node
  for (let part = parts.length - 1; part > 0; part--) {
    if (!at.parent || parts[part] !== `${at.tag}:nth-of-type(${at.nth})`) return false
    at = at.parent
    if (stableId(at.id)) return part === 1 && parts[0] === `#${at.id}`
  }
  return at.depth === 0 && parts[0] === 'body'
}

// Whether the quote named one passage of the document it was posted on, and if not, which ancestors
// told its passage from the copies. Null when that document does not show it.
export function quoteOrigin(document: QuotedText, target: StoredCommentTarget): QuoteOrigin | null {
  const exact = collapse(target.quote?.exact ?? '')
  if (!exact) return null
  const { prefix = '', suffix = '' } = target.quote ?? {}
  const passages: Passage[] = []
  let copies = 0
  for (let at = document.text.indexOf(exact); at >= 0; at = document.text.indexOf(exact, at + 1)) {
    if (++copies > maxCopies) return null
    if (!contextAgrees(document.text, at, at + exact.length, prefix, suffix)) continue
    passages.push({ holder: holderOf(document, at, at + exact.length), below: 0 })
  }
  if (passages.length < 2) return passages.length ? 'unique' : null
  if (!document.nested) return null
  // In document order, the deepest ancestor shared with any copy is shared with a neighbour.
  for (let at = 1; at < passages.length; at++) {
    const depth = shared(passages[at - 1].holder, passages[at].holder).depth + 1
    passages[at - 1].below = Math.max(passages[at - 1].below, depth)
    passages[at].below = depth
  }
  // The stored CSS path names the quoted copy. Without it, every copy must be told apart.
  const selector = target.element?.value ?? ''
  const path = selector.split(' > ')
  const named = selector ? passages.filter(({ holder }) => within(holder, (node) => hasPath(node, path))) : []
  const quoted = named.length ? named : passages
  const id = /^#([^ ]+)/.exec(selector)?.[1]
  return {
    depth: Math.max(...quoted.map(({ below }) => below)),
    id:
      id !== undefined &&
      quoted.every(({ holder, below }) => within(holder, (node) => node.id === id && node.depth >= below)),
  }
}
