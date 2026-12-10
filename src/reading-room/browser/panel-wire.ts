export type GuestEvent = { data: unknown; source: unknown; origin: string }
export type AnchorResult = { handle: string; state: 'anchored' | 'orphaned' | 'elsewhere'; index?: number }
export type SelectionInput = {
  type: 'quote'
  exact: string
  prefix?: string
  suffix?: string
  path?: string
  slide?: { key?: string; index?: number }
  element?: string
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= max
const position = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max

export const fromGuest = (
  event: GuestEvent,
  origin: string,
  source: unknown,
): event is GuestEvent & { data: Record<string, unknown> } =>
  Boolean(source) &&
  event.source === source &&
  event.origin === origin &&
  isRecord(event.data) &&
  event.data.forge === 1
export const slideMessage = (
  m: Record<string, unknown>,
): m is Record<string, unknown> & { index: number; key?: string } =>
  m.type === 'slide' && position(m.index, 1000) && (m.key === undefined || text(m.key, 100))
export const anchoredResults = (m: Record<string, unknown>): AnchorResult[] | null => {
  if (m.type !== 'anchored' || !Array.isArray(m.results) || m.results.length > 2000) return null
  const states: unknown[] = ['anchored', 'orphaned', 'elsewhere']
  const valid = m.results.every(
    (item: unknown) =>
      isRecord(item) &&
      text(item.handle, 200) &&
      states.includes(item.state) &&
      (item.index === undefined || position(item.index, 1000)),
  )
  return valid ? (m.results as AnchorResult[]) : null
}
export const selectionInput = (target: unknown): SelectionInput | null => {
  if (!isRecord(target) || !isRecord(target.quote) || !text(target.quote.exact, 1000)) return null
  const input: SelectionInput = { type: 'quote', exact: target.quote.exact }
  for (const side of ['prefix', 'suffix'] as const) {
    const value = target.quote[side]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 64) return null
    input[side] = value
  }
  if (target.path !== undefined) {
    if (!text(target.path, 512)) return null
    input.path = target.path
  }
  if (target.slide !== undefined) {
    const slide = target.slide
    if (!isRecord(slide) || (slide.key === undefined && slide.index === undefined)) return null
    if (slide.key !== undefined && !text(slide.key, 100)) return null
    if (slide.index !== undefined && !position(slide.index, 10000)) return null
    input.slide =
      slide.key === undefined
        ? { index: slide.index as number }
        : slide.index === undefined
          ? { key: slide.key as string }
          : { key: slide.key as string, index: slide.index as number }
  }
  if (target.element !== undefined) {
    const element = target.element
    if (!isRecord(element) || element.type !== 'CssSelector' || !text(element.value, 1000)) return null
    input.element = element.value
  }
  return input
}
