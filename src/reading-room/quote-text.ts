// The text rules a quote follows, shared by the guest, which reads the shown document, and the
// Worker, which reads the revision a quote was posted on.
export type QuoteOrigin =
  // The document is the one the quote was posted on.
  | 'same'
  // One passage carried the quote in the whole document.
  | 'unique'
  // Several did, and only one was on the target's slide, or in the element whose ID starts its CSS path.
  | { slide: boolean; id: boolean }

export function collapse(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

export function stableId(id: string) {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id)
}

// Whether an element carries this slide key. Only the guest knows which element a deck script declared
// as the slide, so the key proves nothing unless that element carries it too.
export function carriesKey(attributes: Iterable<readonly [string, string]>, key: string) {
  for (const [name, value] of attributes)
    if ((name === 'id' || name.startsWith('data-')) && value.trim() === key) return true
  return false
}

// `text` is already collapsed, so a window two characters longer than the context holds all of it.
function agrees(text: string, at: number, expected: string, before: boolean) {
  const width = expected.length
  if ((before ? text.slice(Math.max(0, at - width), at) : text.slice(at, at + width)) === expected)
    return true
  const want = collapse(expected)
  if (!want) return true
  const near = (before ? text.slice(Math.max(0, at - width - 2), at) : text.slice(at, at + width + 2)).trim()
  return (before ? near.slice(-want.length) : near.slice(0, want.length)) === want
}

export function contextAgrees(text: string, start: number, end: number, prefix: string, suffix: string) {
  return (!prefix || agrees(text, start, prefix, true)) && (!suffix || agrees(text, end, suffix, false))
}
