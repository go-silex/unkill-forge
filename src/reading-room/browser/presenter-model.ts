import type { LinkMessage } from './presenter-link'
import type { ReadyMessage } from './wire'

type Model = Pick<ReadyMessage, 'revision' | 'slides' | 'anchors' | 'drivable' | 'keyed'>
export type Item = { title: string; key?: string; id?: string }
export type Position = {
  index: number
  key?: string
  revision: number
  viewport: { width: number; height: number }
}
export type Notes = { slides: { key: string | number; html: string }[]; global: string }
export interface PresenterState {
  model: Model | null
  nextReady: boolean
  index: number
  key: string | undefined
  shown: number
  nextShown: number
  audience: number
  reloaded: number
  viewport: Position['viewport']
  settle: number
  held: Position | null
  hold: number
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

export function position(m: LinkMessage): m is LinkMessage & Position {
  const viewport = m.viewport as Position['viewport'] | null
  return (
    m.type === 'position' &&
    typeof m.index === 'number' &&
    Number.isSafeInteger(m.index) &&
    m.index >= 0 &&
    m.index <= 1000 &&
    (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100)) &&
    typeof m.revision === 'number' &&
    Number.isSafeInteger(m.revision) &&
    m.revision > 0 &&
    viewport !== null &&
    typeof viewport === 'object' &&
    [viewport.width, viewport.height].every((size) => Number.isSafeInteger(size) && size > 0 && size <= 10000)
  )
}
