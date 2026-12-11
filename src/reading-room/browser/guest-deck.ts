import type { Slide } from './guest-types'

interface ForgeDeckV1 {
  readonly version: 1
  slides(): ReadonlyArray<{ el: Element; key?: string; title?: string }>
  current(): number
  go(index: number, opts?: { instant?: boolean }): void
  onChange(listener: (index: number) => void): () => void
}

export interface DeckAdapter {
  slides: Slide[]
  keyed: boolean
  current: number
  activate(listener: (index: number) => void): void
  go(index: number, instant: boolean): void
  close(): void
}

export function declaredDeck(
  doc: Document,
  win: Window,
  titleOf: (element: Element) => string,
): DeckAdapter | null {
  let unsubscribe: (() => void) | undefined
  let listener: ((index: number) => void) | undefined
  let live = true
  try {
    const deck = (win as Window & { ForgeDeck?: ForgeDeckV1 }).ForgeDeck
    if (
      !deck ||
      deck.version !== 1 ||
      typeof deck.slides !== 'function' ||
      typeof deck.current !== 'function' ||
      typeof deck.go !== 'function' ||
      typeof deck.onChange !== 'function'
    )
      return null
    const entries = deck.slides()
    if (!Array.isArray(entries) || !entries.length || entries.length > 1000) return null
    const ElementClass = doc.defaultView?.Element
    if (!ElementClass) return null
    const elements = new Set<Element>()
    for (const entry of entries) {
      if (
        !entry ||
        !(entry.el instanceof ElementClass) ||
        entry.el.ownerDocument !== doc ||
        elements.has(entry.el) ||
        (entry.key !== undefined &&
          (typeof entry.key !== 'string' || entry.key.length < 1 || entry.key.length > 100)) ||
        (entry.title !== undefined && (typeof entry.title !== 'string' || entry.title.length > 200))
      )
        return null
      elements.add(entry.el)
    }
    const valid = (index: unknown): index is number =>
      typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index <= entries.length
    let current = deck.current()
    if (!valid(current)) return null
    let invalidCallback = false
    const off = deck.onChange((index) => {
      if (!valid(index)) {
        invalidCallback = true
        return
      }
      if (live) listener?.(index)
    })
    if (typeof off !== 'function') return null
    unsubscribe = off
    current = deck.current()
    if (invalidCallback || !valid(current)) {
      live = false
      try {
        off()
      } catch {
        /* authored cleanup */
      }
      return null
    }
    const keys = entries.map((entry) => entry.key)
    const keyed =
      keys.length > 0 && keys.every((key) => key !== undefined) && new Set(keys).size === keys.length
    const slides = entries.map((entry, index) => ({
      el: entry.el,
      index: index + 1,
      title: entry.title ?? titleOf(entry.el),
      ...(keyed ? { key: entry.key } : {}),
    }))
    return {
      slides,
      keyed,
      current,
      activate(next) {
        listener = next
      },
      go(index, instant) {
        try {
          if (instant) deck.go(index, { instant: true })
          else deck.go(index)
        } catch {
          /* authored navigation */
        }
      },
      close() {
        live = false
        listener = undefined
        try {
          unsubscribe?.()
        } catch {
          /* authored cleanup */
        }
      },
    }
  } catch {
    live = false
    try {
      unsubscribe?.()
    } catch {
      /* authored cleanup */
    }
    return null
  }
}
