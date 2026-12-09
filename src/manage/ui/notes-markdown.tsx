import { type Child, Fragment, jsx } from 'hono/jsx'

// Speaker notes render on manage from a Markdown subset (§13): paragraphs, headings, emphasis,
// lists, quotes, code and links. Every text and attribute goes through JSX escaping, so raw
// HTML is shown as text. Headings start at h3 under the console's own h1 and h2.
const maxDepth = 6
const fenceOpen = /^ {0,3}(`{3,}|~{3,})/
const headingLine = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/
const quoteLine = /^ {0,3}>/
const itemLine = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|)$/
const punctuation = /[!-/:-@[-`{-~]/
const word = /[\p{L}\p{N}]/u

const indentOf = (line: string) => line.length - line.trimStart().length
const blank = (line: string) => line.trim() === ''
const ordered = (marker: string) => marker >= '0' && marker <= '9'
const startsBlock = (line: string) =>
  fenceOpen.test(line) || headingLine.test(line) || quoteLine.test(line) || itemLine.test(line)

function safeUrl(value: string) {
  const url = value.trim()
  return /^(?:https?:|mailto:)/i.test(url) && !/[\s\p{Cc}]/u.test(url) ? url : null
}

function closerAt(text: string, delimiter: string, from: number) {
  const char = delimiter[0]
  for (let at = text.indexOf(delimiter, from); at !== -1; at = text.indexOf(delimiter, at + 1)) {
    const before = text[at - 1] ?? ''
    const after = text[at + delimiter.length] ?? ''
    if (!before.trim()) continue
    if (delimiter.length === 1 && (before === char || after === char)) continue
    if (char === '_' && word.test(after)) continue
    return at
  }
  return -1
}

function inline(text: string, depth: number, links: boolean): Child[] {
  const out: Child[] = []
  // A delimiter with no closer after one position has none after any later position either.
  const exhausted = new Set<string>()
  // The next `](` and the `)` after it, reused until the scan passes them.
  let linkClose = -2
  let linkEnd = -1
  const linkAt = (from: number) => {
    if (linkClose < from) {
      linkClose = text.indexOf('](', from)
      linkEnd = linkClose === -1 ? -1 : text.indexOf(')', linkClose + 2)
      if (linkClose === -1) exhausted.add('[')
    }
    if (linkEnd === -1 || text.lastIndexOf('[', linkClose) !== from) return null
    return {
      label: text.slice(from + 1, linkClose),
      href: text.slice(linkClose + 2, linkEnd),
      end: linkEnd + 1,
    }
  }
  let plain = ''
  let at = 0
  const push = (node: Child, next: number) => {
    if (plain) out.push(plain)
    plain = ''
    out.push(node)
    at = next
  }
  while (at < text.length) {
    const char = text[at]
    if (char === '\\' && punctuation.test(text[at + 1] ?? '')) {
      plain += text[at + 1]
      at += 2
    } else if (char === '`') {
      let run = 1
      while (text[at + run] === '`') run++
      const fence = '`'.repeat(run)
      const end = exhausted.has(fence) ? -1 : text.indexOf(fence, at + run)
      if (end === -1) {
        exhausted.add(fence)
        plain += fence
        at += run
      } else
        push(
          jsx(
            'code',
            {},
            text
              .slice(at + run, end)
              .replace(/\s+/g, ' ')
              .trim(),
          ),
          end + run,
        )
    } else if (char === '[' && links && depth < maxDepth && !exhausted.has('[')) {
      const link = linkAt(at)
      const href = link && safeUrl(link.href)
      if (!link) {
        plain += char
        at++
      } else if (href) {
        const label = inline(link.label, depth + 1, false)
        push(jsx('a', { href, rel: 'noopener noreferrer', target: '_blank' }, ...label), link.end)
      } else push(text.slice(at, link.end), link.end)
    } else if ((char === '*' || char === '_') && depth < maxDepth) {
      const delimiter = text[at + 1] === char ? char + char : char
      const inner = at + delimiter.length
      const opens =
        !exhausted.has(delimiter) &&
        (text[inner] ?? '').trim() !== '' &&
        !(char === '_' && word.test(text[at - 1] ?? ''))
      const end = opens ? closerAt(text, delimiter, inner) : -1
      if (opens && end === -1) exhausted.add(delimiter)
      if (end === -1) {
        plain += delimiter
        at = inner
      } else {
        const content = inline(text.slice(inner, end), depth + 1, links)
        push(jsx(delimiter.length === 2 ? 'strong' : 'em', {}, ...content), end + delimiter.length)
      }
    } else {
      plain += char
      at++
    }
  }
  if (plain) out.push(plain)
  return out
}

function listAt(lines: string[], start: number, depth: number): [Child, number] {
  const first = itemLine.exec(lines[start]) as RegExpExecArray
  const numbered = ordered(first[2])
  const items: Child[] = []
  let at = start
  while (at < lines.length) {
    const item = itemLine.exec(lines[at])
    if (!item || ordered(item[2]) !== numbered) break
    const offset = item[1].length + item[2].length + Math.max(1, Math.min(item[3]?.length ?? 1, 4))
    const body = [item[4] ?? '']
    let loose = false
    at++
    while (at < lines.length) {
      const line = lines[at]
      if (blank(line)) {
        let next = at + 1
        while (next < lines.length && blank(lines[next])) next++
        if (next >= lines.length || indentOf(lines[next]) < offset) break
        body.push(...lines.slice(at, next).map(() => ''))
        loose = true
        at = next
      } else if (indentOf(line) >= offset) {
        body.push(line.slice(offset))
        at++
      } else if (startsBlock(line)) break
      else {
        body.push(line.trim())
        at++
      }
    }
    const nested = loose || body.slice(1).some(startsBlock)
    items.push(jsx('li', {}, ...(nested ? blocks(body, depth + 1) : inline(body.join('\n'), depth, true))))
    let next = at
    while (next < lines.length && blank(lines[next])) next++
    const following = next < lines.length ? itemLine.exec(lines[next]) : null
    if (!following || ordered(following[2]) !== numbered) break
    at = next
  }
  const startNumber = numbered ? Number.parseInt(first[2], 10) : 1
  const list = numbered
    ? jsx('ol', startNumber === 1 ? {} : { start: startNumber }, ...items)
    : jsx('ul', {}, ...items)
  return [list, at]
}

function blocks(lines: string[], depth: number): Child[] {
  const out: Child[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at]
    if (blank(line)) {
      at++
      continue
    }
    const fence = fenceOpen.exec(line)
    if (fence) {
      const marker = fence[1]
      const body: string[] = []
      at++
      while (at < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[at])
        at++
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break
        body.push(lines[at - 1])
      }
      out.push(jsx('pre', {}, jsx('code', {}, body.join('\n'))))
      continue
    }
    const heading = headingLine.exec(line)
    if (heading) {
      const text = (heading[2] ?? '').replace(/(?:^|[ \t]+)#+$/, '')
      out.push(jsx(`h${Math.min(heading[1].length + 2, 6)}`, {}, ...inline(text, depth, true)))
      at++
      continue
    }
    if (depth < maxDepth && quoteLine.test(line)) {
      const body: string[] = []
      while (at < lines.length && quoteLine.test(lines[at])) body.push(lines[at++].replace(/^ {0,3}> ?/, ''))
      out.push(jsx('blockquote', {}, ...blocks(body, depth + 1)))
      continue
    }
    if (depth < maxDepth && itemLine.test(line)) {
      const [list, next] = listAt(lines, at, depth)
      out.push(list)
      at = next
      continue
    }
    const paragraph = [line.trim()]
    at++
    while (at < lines.length && !blank(lines[at]) && !startsBlock(lines[at]))
      paragraph.push(lines[at++].trim())
    out.push(jsx('p', {}, ...inline(paragraph.join('\n'), depth, true)))
  }
  return out
}

export async function renderNotes(markdown: string): Promise<string> {
  if (!markdown.trim()) return ''
  const lines = markdown
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/^[ \t]+/, (space) => space.replaceAll('\t', '    ')))
  return String(await jsx(Fragment, {}, ...blocks(lines, 0)).toString())
}
