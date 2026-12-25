import { type DefaultTreeAdapterTypes, defaultTreeAdapter, parse } from 'parse5'
import { collapse, contextAgrees } from '../reading-room/quote-text'
import type { StoredCommentTarget } from './comment-input'

const maxCopies = 10_000
// The attributes of one tag are all held before they can be counted.
export const maxDocumentBytes = 2 * 1024 * 1024
// Elements, attributes and comments of one document. Text, scripts and embedded images cost little.
const maxParts = 50_000
// Some steps of the HTML standard scan every open element.
const maxDepth = 512
// Browsers used to drop anything but options from a select, and newer ones keep it.
const richSelect =
  /<select(?=[\s/>])[^<]*(?:<(?:\/?(?:option|optgroup|hr)(?=[\s/>])|!--)[^<]*)*<(?!\/?(?:option|optgroup|hr)[\s/>]|\/select[\s/>]|!--)/i

const unlike = 'Browsers may read this markup differently'

// The elements the guest skips. In an SVG drawing it reads them.
function isHidden({ namespaceURI, tagName }: DefaultTreeAdapterTypes.Element) {
  return namespaceURI === 'http://www.w3.org/1999/xhtml' && /^(?:script|style|noscript)$/.test(tagName)
}

// The text of a stored HTML document as the guest flattens it. Scripts do not run, so what they write
// is absent.
export function quotedText(html: string): string {
  let depth = 0
  let parts = 0
  let hasRichSelect: boolean | undefined
  function count(added: number) {
    parts += added
    if (parts > maxParts) throw new RangeError('The document has too much markup')
  }
  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement(tag, namespace, attributes) {
      count(1 + attributes.length)
      if (tag === 'select') hasRichSelect ??= richSelect.test(html)
      if (hasRichSelect || /^(?:frameset|foreignobject)$/.test(tag)) throw new RangeError(unlike)
      return defaultTreeAdapter.createElement(tag, namespace, attributes)
    },
    createCommentNode(data) {
      count(1)
      // Shown in some parts of a drawing, where the parser takes it for a comment.
      if (data.startsWith('[CDATA[')) throw new RangeError(unlike)
      return defaultTreeAdapter.createCommentNode(data)
    },
    // Never shown, and costly to keep.
    insertText(parent, text) {
      if (!('namespaceURI' in parent && isHidden(parent))) defaultTreeAdapter.insertText(parent, text)
    },
    onItemPush() {
      if (++depth > maxDepth) throw new RangeError('The document is nested too deeply')
    },
    onItemPop() {
      depth--
    },
  }
  const root = parse(html, { treeAdapter }).childNodes.find(({ nodeName }) => nodeName === 'html')
  const body = root && 'childNodes' in root && root.childNodes.find(({ nodeName }) => nodeName === 'body')
  const texts: string[] = []
  const nodes: DefaultTreeAdapterTypes.ChildNode[] = body ? [body] : []
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    if ('value' in node) texts.push(node.value)
    else if ('childNodes' in node && !isHidden(node))
      for (let at = node.childNodes.length - 1; at >= 0; at--) nodes.push(node.childNodes[at])
  }
  return collapse(texts.join(''))
}

// Whether one passage of the document a quote was posted on carried its text in its context. Nothing
// else in a page, such as an ID or a slide key, proves which of several copies was quoted: a revision
// can move it to another element.
export function namesOnePassage(text: string, { quote }: StoredCommentTarget) {
  const exact = collapse(quote?.exact ?? '')
  if (!exact) return false
  const { prefix = '', suffix = '' } = quote ?? {}
  let copies = 0
  let passages = 0
  for (let at = text.indexOf(exact); at >= 0; at = text.indexOf(exact, at + 1)) {
    if (++copies > maxCopies) return false
    if (contextAgrees(text, at, at + exact.length, prefix, suffix) && ++passages > 1) return false
  }
  return passages === 1
}
