import { collapse, contextAgrees } from '../reading-room/quote-text'
import { decodeText } from './character-references'
import type { StoredCommentTarget } from './comment-input'

const maxCopies = 10_000
// These hold text up to their end tag, never elements.
const textTags = /^(?:script|style|noscript|textarea|title|iframe|xmp|noembed|noframes)$/
const hiddenTags = /^(?:script|style|noscript|title)$/

// The text of a stored HTML document as the guest flattens it. Null when what a browser would show is
// uncertain. Scripts do not run, so their text is absent. A page of comments may read many documents:
// HTMLRewriter calls back per node, about 70 times slower.
export function quotedText(html: string): string | null {
  const token =
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?][^>]*>|<\/([a-z][^\s/>]*)[^>]*>|<([a-z][^\s/>]*)((?:[^"'>]|"[^"]*"|'[^']*')*)>|[^<]+|<(?![a-z/!?])/giy
  const runs: string[] = []
  let space = false
  let templates = 0
  let foreign = 0

  function addText(value: string) {
    const words = value.replace(/\s+/g, ' ')
    const run = words.trim()
    const spaced = runs.length > 0 && (space || words.startsWith(' '))
    space = run ? words.endsWith(' ') : spaced
    if (run) runs.push(spaced ? ` ${run}` : run)
  }

  while (token.lastIndex < html.length) {
    const match = token.exec(html)
    // Markup this scan does not follow.
    if (!match) return null
    const ended = match[1]?.toLowerCase()
    const tag = match[2]?.toLowerCase()
    if (ended !== undefined) {
      if (ended === 'template') templates = Math.max(0, templates - 1)
      if (ended === 'svg' || ended === 'math') foreign = Math.max(0, foreign - 1)
      continue
    }
    if (tag === undefined) {
      if (templates || /^<./.test(match[0])) continue
      const value = decodeText(match[0])
      if (value === null) return null
      addText(value)
      continue
    }
    if (tag === 'plaintext') return null
    if (tag === 'svg' || tag === 'math') {
      if (!match[3].endsWith('/')) foreign++
      continue
    }
    // Inside SVG and MathML every element holds markup, and the guest reads all its text.
    if (foreign) continue
    if (tag === 'template') templates++
    // A browser drops a line feed right after these start tags.
    if (/^(?:pre|listing|textarea)$/.test(tag)) {
      if (html.startsWith('\r\n', token.lastIndex)) token.lastIndex += 2
      else if (/[\r\n]/.test(html.charAt(token.lastIndex))) token.lastIndex++
    }
    if (!textTags.test(tag)) continue
    const end = new RegExp(`</${tag}(?=[\\s/>])[^>]*>`, 'gi')
    end.lastIndex = token.lastIndex
    const closing = end.exec(html)
    if (!closing) return null
    if (!templates && !hiddenTags.test(tag)) {
      const source = html.slice(token.lastIndex, closing.index)
      const value = tag === 'textarea' ? decodeText(source) : source
      if (value === null) return null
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
