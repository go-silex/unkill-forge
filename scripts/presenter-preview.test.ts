import { expect, test } from 'bun:test'
import { presenterPreviewSource } from '../src/reading-room/presenter-preview'

function mountPreview() {
  const origin = 'https://read.example.test'
  const sent: Record<string, unknown>[] = []
  const source = { postMessage: (message: Record<string, unknown>) => sent.push(message) }
  const frame = { style: { opacity: '', position: '' }, contentWindow: source }
  const unavailable = { hidden: true }
  const create = new Function(`${presenterPreviewSource};return presenterPreview`)() as (
    frame: { style: { opacity: string; position: string }; contentWindow: typeof source },
    unavailable: { hidden: boolean },
    origin: string,
  ) => {
    reset(): void
    request(message: Record<string, unknown>, revision: number): void
    accept(event: { source: object; origin: string; data: Record<string, unknown> }): boolean
  }
  const preview = create(frame, unavailable, origin)
  const select = (index: number, revision: number) => {
    preview.reset()
    preview.request({ forge: 1, type: 'goto', index }, revision)
    const request = sent.at(-1)
    return { forge: 1, type: 'preview', token: request?.preview, revision: request?.revision, index }
  }
  return { preview, frame, unavailable, select, origin, source }
}

test('a replaced preview stays masked until its own target and revision are acknowledged', () => {
  const { preview, frame, unavailable, select, origin, source } = mountPreview()
  const old = select(2, 1)
  const current = select(3, 2)
  for (const data of [old, { ...current, revision: 1 }, { ...current, index: 2 }]) {
    preview.accept({ source, origin, data })
    expect(frame.style.opacity).toBe('0')
    expect(unavailable.hidden).toBe(true)
  }
  preview.accept({ source: {}, origin, data: current })
  preview.accept({ source, origin: 'https://other.example.test', data: current })
  expect(frame.style.opacity).toBe('0')
  preview.accept({ source, origin, data: current })
  expect(frame.style.opacity).toBe('')
  expect(frame.style.position).toBe('')
})

test('only the current unavailable result can replace a pending preview with the notice', () => {
  const { preview, frame, unavailable, select, origin, source } = mountPreview()
  const old = select(2, 1)
  const current = select(3, 1)
  preview.accept({ source, origin, data: { ...old, type: 'preview-unavailable' } })
  expect(unavailable.hidden).toBe(true)
  preview.accept({ source, origin, data: { ...current, type: 'preview-unavailable' } })
  expect(unavailable.hidden).toBe(false)
  expect(frame.style.opacity).toBe('0')
  select(2, 1)
  expect(unavailable.hidden).toBe(true)
})
