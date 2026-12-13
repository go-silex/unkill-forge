// HTMLRewriter reports source attributes, not the character references a reader sees.
// Social field names use ASCII letters and the punctuation below.
const names: Record<string, string> = { colon: ':', lowbar: '_', UnderBar: '_', Tab: '\t', NewLine: '\n' }

export function metaKey(tag: Element) {
  const key = tag.getAttribute('property') ?? tag.getAttribute('name') ?? ''
  return key
    .replace(/&#(x[\da-f]+|\d+);?|&([a-z]+);/gi, (original, number: string, name: string) => {
      if (name) return Object.hasOwn(names, name) ? names[name] : original
      const hex = number[0].toLowerCase() === 'x'
      const code = Number.parseInt(hex ? number.slice(1) : number, hex ? 16 : 10)
      return code < 128 ? String.fromCharCode(code) : original
    })
    .trim()
    .toLowerCase()
}

const empty = ['base', 'basefont', 'bgsound', 'link', 'meta']
const containers = ['title', 'script', 'style', 'noscript', 'template', 'noframes']

// A document can omit either or both head tags and the body start tag. Treat the
// first body token as a hard boundary, including non-whitespace character data.
// Contents of scripts, templates, etc. are not metadata of the surrounding page.
export function headElements(
  element: (tag: Element, inHead: boolean) => void,
  bodyText?: (chunk: Text) => void,
  endTitle?: () => void,
) {
  let closed = false
  let nested = false
  return new HTMLRewriter()
    .on('*', {
      element(tag) {
        if (closed || nested || tag.tagName === 'html') return
        if (tag.tagName === 'head') {
          tag.onEndTag(() => {
            closed = true
          })
        } else if (containers.includes(tag.tagName)) {
          nested = true
          const title = tag.tagName === 'title'
          tag.onEndTag(() => {
            nested = false
            if (title) endTitle?.()
          })
        } else if (!empty.includes(tag.tagName)) closed = true
        element(tag, !closed)
      },
    })
    .onDocument({
      text(chunk) {
        if (closed || nested || !/[^\t\n\f\r ]/.test(chunk.text)) return
        closed = true
        bodyText?.(chunk)
      },
    })
}
