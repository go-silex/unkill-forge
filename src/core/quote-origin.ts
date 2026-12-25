import { collapse, contextAgrees } from '../reading-room/quote-text'
import { decodeText } from './character-references'
import type { StoredCommentTarget } from './comment-input'

const maxCopies = 10_000
// These hold text up to their end tag, never elements.
const textTags = /^(?:script|style|noscript|textarea|title|iframe|xmp|noembed|noframes)$/
const hiddenTags = /^(?:script|style|noscript|title)$/
const headTags = /^(?:html|head|meta|link|base|title|script|style|noscript|template)$/
const voidTags = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/
const cellTags = /^(?:td|th|caption)$/
const tableTags = /^(?:table|thead|tbody|tfoot|tr|colgroup|col)$/
// HTML elements that end an SVG or MathML drawing when they appear directly in it.
const breakoutTags =
  /^(?:b|big|blockquote|body|br|center|code|dd|div|dl|dt|em|embed|font|h[1-6]|head|hr|i|img|li|menu|meta|nobr|ol|p|ruby|s|small|span|strong|strike|sub|sup|tt|u|ul|var)$/
// HTML elements with rules of their own, not followed inside a drawing.
const specialTags =
  /^(?:template|noscript|textarea|iframe|xmp|noembed|noframes|pre|listing|select|table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col)$/
// Attributes whose quotes a browser reads as this scan does.
const plainAttributes =
  /^(?:[\t\n\f\r /]|[^\t\n\f\r /"'=]+(?![^\t\n\f\r /"'=])(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'=]+(?:=[^\t\n\f\r "'=]*)*(?=[\t\n\f\r ]|$)))?)*$/

type Open = { tag: string; kind: 'svg' | 'math' | 'html' }

// The text of a stored HTML document as the guest flattens it. Scripts do not run, so their text is
// absent. Null as soon as the markup needs more than this scan to be read as a browser reads it: a
// wrong text could hide a second copy of a quote. A page of comments may read many documents:
// HTMLRewriter calls back per node, about 70 times slower.
export function quotedText(html: string): string | null {
  const token =
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?][^>]*>|<\/([a-z][^\t\n\f\r />]*)[^>]*>|<([a-z][^\t\n\f\r />]*)((?:[^"'>]|"[^"]*"|'[^']*')*)>|[^<]+|<(?![a-z/!?])/giy
  const runs: string[] = []
  let space = false
  let templates = 0
  // Elements open since the start of a drawing, which must be closed in order.
  const drawing: Open[] = []
  let inBody = false
  // Directly in a table, where a browser moves text out.
  let betweenCells = false

  function addText(value: string) {
    const words = value.replace(/\s+/g, ' ')
    const run = words.trim()
    const spaced = runs.length > 0 && (space || words.startsWith(' '))
    space = run ? words.endsWith(' ') : spaced
    if (run) runs.push(spaced ? ` ${run}` : run)
  }

  function endTag(tag: string) {
    if (drawing.length) return drawing.pop()?.tag === tag
    if (tag === 'template') templates = Math.max(0, templates - 1)
    if (templates) return true
    if (tag === 'table') betweenCells = false
    else if (cellTags.test(tag) || tableTags.test(tag)) betweenCells = true
    return true
  }

  // False when the element is not followed.
  function drawingTag(tag: string, closed: boolean) {
    if (specialTags.test(tag)) return false
    const parent = drawing.at(-1)?.kind ?? 'html'
    let kind = parent
    if (tag === 'svg' || tag === 'math') kind = tag
    else if (parent !== 'html' && breakoutTags.test(tag)) return false
    else if (parent !== 'svg' && /^(?:script|style|title)$/.test(tag)) return false
    else if (parent === 'svg' && /^(?:foreignobject|desc|title)$/.test(tag)) kind = 'html'
    // An HTML element ignores a closing slash.
    if (parent === 'html' && kind === 'html' ? !voidTags.test(tag) : !closed) drawing.push({ tag, kind })
    return true
  }

  // False when the element is not followed. Outside a template, where nothing shows.
  function pageTag(tag: string) {
    if (cellTags.test(tag)) betweenCells = false
    else if (tableTags.test(tag)) betweenCells = true
    if (tag === 'title' && inBody && !drawing.length) return false
    if (!headTags.test(tag)) inBody = true
    return true
  }

  while (token.lastIndex < html.length) {
    const match = token.exec(html)
    if (!match) return null
    const ended = match[1]?.toLowerCase()
    const tag = match[2]?.toLowerCase()
    if (ended !== undefined) {
      if (/["']/.test(match[0]) || !endTag(ended)) return null
      continue
    }
    if (tag === undefined) {
      if (/^<./.test(match[0])) {
        if (drawing.length && match[0].startsWith('<![')) return null
        continue
      }
      if (templates || !match[0].trim()) {
        if (!templates) addText(match[0])
        continue
      }
      const value = decodeText(match[0])
      if (value === null || betweenCells) return null
      inBody = true
      addText(value)
      continue
    }
    const attributes = match[3]
    if (!plainAttributes.test(attributes) || /^(?:plaintext|frameset|selectedcontent)$/.test(tag)) return null
    if (!templates && !pageTag(tag)) return null
    if (drawing.length || tag === 'svg' || tag === 'math') {
      const closed = attributes.endsWith('/')
      // An unquoted value may own the slash.
      if (closed && /[^\t\n\f\r "'/]\/$/.test(attributes) && attributes.includes('=')) return null
      if (!drawingTag(tag, closed)) return null
      continue
    }
    if (tag === 'template') templates++
    // A browser drops a line feed right after these start tags.
    if (/^(?:pre|listing|textarea)$/.test(tag)) {
      if (html.startsWith('&#', token.lastIndex)) return null
      if (html.startsWith('\r\n', token.lastIndex)) token.lastIndex += 2
      else if (/[\r\n]/.test(html.charAt(token.lastIndex))) token.lastIndex++
    }
    if (!textTags.test(tag)) continue
    const end = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])[^>]*>`, 'gi')
    end.lastIndex = token.lastIndex
    const closing = end.exec(html)
    if (!closing || /["']/.test(closing[0])) return null
    const source = html.slice(token.lastIndex, closing.index)
    // A script inside a comment inside a script moves its end.
    if (tag === 'script' && /<!--[\s\S]*<script/i.test(source)) return null
    if (!templates && !hiddenTags.test(tag)) {
      const value = tag === 'textarea' ? decodeText(source) : source
      if (value === null || betweenCells) return null
      addText(value)
    }
    token.lastIndex = end.lastIndex
  }
  return runs.join('')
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
