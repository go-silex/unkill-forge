import type { LinkMessage } from './presenter-link'
import type { ReadyMessage } from './wire'

export type Item = { title: string; key?: string; id?: string }
type Viewport = { width: number; height: number }
type AudienceDisplay = { revision: number; viewport: Viewport }
export type Notes = { slides: { key: string | number; html: string }[]; global: string }
export interface PresenterState {
  model: ReadyMessage | null
  nextModel: ReadyMessage | null
  currentReady: boolean
  index: number
  followed: number
  seq: number
  shown: number
  nextShown: number
  audience: number
  currentReloaded: number
  nextReloaded: number
  viewport: Viewport
  started: number
  notes: Map<number, Notes | null>
}

export const viewNames = [
  'position',
  'hint',
  'clock',
  'timer',
  'link',
  'warning',
  'next-box',
  'slide-notes',
  'global-notes',
]

export function audienceDisplay(m: LinkMessage): m is LinkMessage & AudienceDisplay {
  const viewport = m.viewport as Viewport | null
  return (
    m.type === 'display' &&
    typeof m.revision === 'number' &&
    Number.isSafeInteger(m.revision) &&
    m.revision > 0 &&
    viewport !== null &&
    typeof viewport === 'object' &&
    [viewport.width, viewport.height].every((size) => Number.isSafeInteger(size) && size > 0 && size <= 10000)
  )
}

export function navigation(m: LinkMessage): m is LinkMessage & { seq: number; index: number } {
  return (
    m.type === 'goto' &&
    typeof m.seq === 'number' &&
    Number.isSafeInteger(m.seq) &&
    m.seq > 0 &&
    typeof m.index === 'number' &&
    Number.isSafeInteger(m.index) &&
    m.index > 0 &&
    m.index <= 1000
  )
}

export function sendNavigation(
  frame: HTMLIFrameElement,
  model: ReadyMessage,
  index: number,
  origin: string,
  preview = false,
) {
  if (model.slides.length) {
    if (model.drivable && index <= model.slides.length)
      frame.contentWindow?.postMessage(
        preview && model.instant === true
          ? { forge: 1, type: 'goto', index, instant: true }
          : {
              forge: 1,
              type: 'goto',
              index,
            },
        origin,
      )
  } else {
    const anchor = model.anchors[index - 1]
    if (anchor) frame.contentWindow?.postMessage({ forge: 1, type: 'goto', anchor: anchor.id }, origin)
  }
}

const steps = {
  ArrowRight: 1,
  ArrowDown: 1,
  PageDown: 1,
  ' ': 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  PageUp: -1,
  Home: 0,
  End: 0,
}

export function navigationKey(event: KeyboardEvent) {
  return (
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.defaultPrevented &&
    Object.hasOwn(steps, event.key)
  )
}

export function navigationTarget(key: string, index: number, total: number) {
  if (!Object.hasOwn(steps, key)) return undefined
  return key === 'Home' ? 1 : key === 'End' ? total : index + steps[key as keyof typeof steps]
}
