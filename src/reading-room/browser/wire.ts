export interface ReadyMessage {
  forge: 1
  type: 'ready'
  path: string
  revision: number
  drivable: boolean
  keyed: boolean
  current?: number
  instant?: boolean
  slides: { index: number; title: string; key?: string }[]
  anchors: { id: string; title: string }[]
}

export interface SlideMessage {
  forge: 1
  type: 'slide'
  index: number
  key?: string
}

type WireEvent = { data: unknown; source: unknown; origin: string }
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max
const index = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1000
const list = (value: unknown, item: (entry: unknown) => boolean) =>
  Array.isArray(value) && value.length <= 1000 && value.every(item)

export function ready(
  event: WireEvent,
  origin: string,
  source: unknown,
): event is WireEvent & { data: ReadyMessage } {
  if (!source || event.source !== source || event.origin !== origin) return false
  const m = event.data as ReadyMessage | null
  return (
    m !== null &&
    typeof m === 'object' &&
    m.forge === 1 &&
    m.type === 'ready' &&
    typeof m.path === 'string' &&
    /^.{1,512}$/su.test(m.path) &&
    !/^\//.test(m.path) &&
    !/(^|\/)\.|[\\\p{Cc}]|\/\/|\/$/u.test(m.path) &&
    Number.isSafeInteger(m.revision) &&
    m.revision > 0 &&
    typeof m.drivable === 'boolean' &&
    typeof m.keyed === 'boolean' &&
    (m.instant === undefined || typeof m.instant === 'boolean') &&
    list(m.slides, (entry) => {
      const item = entry as ReadyMessage['slides'][number] | null
      return Boolean(
        item &&
          index(item.index) &&
          text(item.title, 200) &&
          (item.key === undefined || (item.key && text(item.key, 100))),
      )
    }) &&
    (m.current === undefined || (index(m.current) && m.current <= m.slides.length)) &&
    list(m.anchors, (entry) => {
      const item = entry as ReadyMessage['anchors'][number] | null
      return Boolean(item && item.id && text(item.id, 512) && text(item.title, 200))
    })
  )
}

export function slide(
  event: WireEvent,
  origin: string,
  source: unknown,
): event is WireEvent & { data: SlideMessage } {
  if (!source || event.source !== source || event.origin !== origin) return false
  const m = event.data as SlideMessage | null
  return (
    m !== null &&
    typeof m === 'object' &&
    m.forge === 1 &&
    m.type === 'slide' &&
    index(m.index) &&
    (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100))
  )
}
