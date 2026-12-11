import type { DeckAdapter } from './guest-deck'

export type HashMode = 'id' | 'index' | 'slash'
export interface RevealApi {
  getSlides(): ArrayLike<Element>
  slide(horizontal: number, vertical?: number): void
  getCurrentSlide?(): Element
  getIndices?(element: Element): { h: number; v: number }
  on?(event: string, listener: () => void): void
}
export interface Slide {
  el: Element
  index: number
  title: string
  key?: string
}
export interface Model {
  classes: string[]
  current: number
  drivable: boolean
  hashMode: HashMode | null
  anchors: Array<{ el: Element; id: string; title: string }>
  kind: 'deck' | 'page'
  keyed: boolean
  deck: DeckAdapter | null
  reveal: RevealApi | null
  slides: Slide[]
}
export interface Room {
  frame: HTMLIFrameElement
  manageOrigin: string
  entryPath: string
  revision: number
  classes: string[]
  prefix: string
  model: Model | null
  win: Window | null
  doc: Document | null
  shown: string
  highlights: Map<string, Range>
  observer: MutationObserver | null
  post(message: unknown): void
}
export type LoadedRoom = Room & { model: Model; win: Window; doc: Document }
export type QuoteTarget = {
  path: string
  quote: { type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string }
  slide?: { index: number; key?: string }
  element?: { type: 'CssSelector'; value: string }
}
export type Resolution =
  | { state: 'orphaned' | 'elsewhere' }
  | { state: 'anchored'; range?: Range; index?: number }
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}
