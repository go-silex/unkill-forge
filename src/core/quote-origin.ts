import { collapse, contextAgrees, type QuoteOrigin } from '../reading-room/quote-text'
import { decodeText } from './character-references'
import type { StoredCommentTarget } from './comment-input'

type Node = {
  parent: Node | null
  tag: string
  source: string
  attributes?: Map<string, string>
  // Below the body, which is 0.
  depth: number
  hidden: boolean
}
export type QuotedText = {
  text: string
  starts: number[]
  nodes: Node[]
  nested: boolean
  // The slides the guest detects, and whether they carry `data-forge-slide`.
  slides: Node[]
  marked: boolean
}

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

export function attributesOf(node: Node) {
  if (node.attributes) return node.attributes
  const found = new Map<string, string>()
  for (const [, name, double, single, bare] of node.source.matchAll(
    /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g,
  )) {
    const value = double ?? single ?? bare ?? ''
    if (!found.has(name.toLowerCase())) found.set(name.toLowerCase(), decodeText(value) ?? value)
  }
  node.attributes = found
  return found
}
function hasClass(node: Node, name: string) {
  return /class/i.test(node.source) && (attributesOf(node).get('class') ?? '').split(/\s+/).includes(name)
}

// The text of a stored HTML document as the guest flattens it, with the element of each run. Null
// when what a browser would show is uncertain. Scripts do not run, so their text is absent. A page of
// comments may read many documents: HTMLRewriter calls back per node, about 70 times slower.
export function quotedText(html: string): QuotedText | null {
  const token =
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?][^>]*>|<\/([a-z][^\s/>]*)[^>]*>|<([a-z][^\s/>]*)((?:[^"'>]|"[^"]*"|'[^']*')*)>|[^<]+|<(?![a-z/!?])/giy
  const body: Node = { parent: null, tag: 'body', source: '', depth: 0, hidden: false }
  const open = [body]
  const starts: number[] = []
  const nodes: Node[] = []
  const runs: string[] = []
  const marked: Node[] = []
  const reveal = new Set<Node>()
  const sections: Node[] = []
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
  // The markup behind the guest's detection order: marked elements, Reveal.js slides, `section.slide`.
  function addSlide(node: Node) {
    if (/data-forge-slide/i.test(node.source) && attributesOf(node).has('data-forge-slide')) marked.push(node)
    if (node.tag !== 'section') return
    if (hasClass(node, 'slide')) sections.push(node)
    if (!within(node.parent, (at) => hasClass(at, 'slides'))) return
    // Reveal.js counts the inner slides of a vertical stack, not the stack.
    if (node.parent) reveal.delete(node.parent)
    if (!/data-visibility/i.test(node.source)) reveal.add(node)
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
      if (tag === 'body') {
        body.source = match[3]
        addSlide(body)
      }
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
    const foreign = within(parent, (node) => node.tag === 'svg' || node.tag === 'math') !== null
    const node: Node = {
      parent,
      tag,
      source: match[3],
      depth: parent.depth + 1,
      hidden: parent.hidden || hiddenTags.has(tag) || (tag === 'title' && !foreign),
    }
    if (!parent.hidden) addSlide(node)
    if (voidTags.test(tag) || (match[3].endsWith('/') && (foreign || tag === 'svg' || tag === 'math')))
      continue
    // A browser drops a line feed right after these start tags.
    if (!foreign && /^(?:pre|listing|textarea)$/.test(tag)) {
      if (html.startsWith('\r\n', token.lastIndex)) token.lastIndex += 2
      else if (/[\r\n]/.test(html.charAt(token.lastIndex))) token.lastIndex++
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
  return {
    text: runs.join(''),
    starts,
    nodes,
    nested: nested && open.length === 1,
    slides: marked.length ? marked : reveal.size ? [...reveal] : sections,
    marked: marked.length > 0,
  }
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

// The slide the target names. A deck script chooses its own keys, commonly from an attribute.
function onSlide({ slides, marked }: QuotedText, slide: NonNullable<StoredCommentTarget['slide']>) {
  const { key, index } = slide
  if (!key) {
    const named = index === undefined ? undefined : slides[index - 1]
    return (node: Node) => node === named
  }
  if (marked) return (node: Node) => attributesOf(node).get('data-forge-slide')?.trim() === key
  return (node: Node) =>
    [...attributesOf(node)].some(
      ([name, value]) => (name === 'id' || name.startsWith('data-')) && value.trim() === key,
    )
}

// Whether the quote named one passage of the document it was posted on, and if not, whether the
// target's slide or identified element held only one. Null when nothing singles it out.
export function quoteOrigin(document: QuotedText, target: StoredCommentTarget): QuoteOrigin | null {
  const exact = collapse(target.quote?.exact ?? '')
  if (!exact) return null
  const { prefix = '', suffix = '' } = target.quote ?? {}
  const holders: Node[] = []
  let copies = 0
  for (let at = document.text.indexOf(exact); at >= 0; at = document.text.indexOf(exact, at + 1)) {
    if (++copies > maxCopies) return null
    if (contextAgrees(document.text, at, at + exact.length, prefix, suffix))
      holders.push(holderOf(document, at, at + exact.length))
  }
  if (holders.length < 2) return holders.length ? 'unique' : null
  if (!document.nested) return null
  const holdsOne = (match: (node: Node) => boolean) =>
    holders.filter((holder) => within(holder, match)).length === 1
  const id = /^#([^ ]+)/.exec(target.element?.value ?? '')?.[1]
  const slide = target.slide !== undefined && holdsOne(onSlide(document, target.slide))
  const named = id !== undefined && holdsOne((node) => attributesOf(node).get('id') === id)
  return slide || named ? { slide, id: named } : null
}
