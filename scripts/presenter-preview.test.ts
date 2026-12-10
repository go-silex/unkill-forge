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

test('only the exact visible lease can revoke its preview', () => {
  const { preview, frame, unavailable, select, origin, source } = mountPreview()
  const visible = select(2, 1)
  expect(preview.accept({ source, origin, data: visible })).toBe(true)
  const revoke = { ...visible, type: 'preview-revoked' }
  for (const data of [
    { ...revoke, token: Number(revoke.token) + 1 },
    { ...revoke, revision: 2 },
    { ...revoke, index: 3 },
    { ...revoke, forge: 0 },
  ])
    expect(preview.accept({ source, origin, data })).toBe(false)
  expect(preview.accept({ source: {}, origin, data: revoke })).toBe(false)
  expect(preview.accept({ source, origin: 'https://other.example.test', data: revoke })).toBe(false)
  expect(frame.style.opacity).toBe('')
  expect(preview.accept({ source, origin, data: revoke })).toBe(true)
  expect(frame.style.opacity).toBe('0')
  expect(frame.style.position).toBe('fixed')
  expect(unavailable.hidden).toBe(true)
  expect(preview.accept({ source, origin, data: revoke })).toBe(false)
})

test('an obsolete revocation cannot cancel a pending or newer lease for the same slide', () => {
  const { preview, frame, select, origin, source } = mountPreview()
  const old = select(2, 1)
  preview.accept({ source, origin, data: old })
  const fresh = select(2, 1)
  const revoked = { ...old, type: 'preview-revoked' }
  expect(preview.accept({ source, origin, data: revoked })).toBe(false)
  expect(preview.accept({ source, origin, data: fresh })).toBe(true)
  expect(frame.style.opacity).toBe('')
  expect(preview.accept({ source, origin, data: revoked })).toBe(false)
  expect(frame.style.opacity).toBe('')
  expect(preview.accept({ source, origin, data: { ...fresh, type: 'preview-revoked' } })).toBe(true)
  expect(frame.style.opacity).toBe('0')
})

test('unavailable and scrolling results grant no revocable slide lease', () => {
  const { preview, frame, unavailable, select, origin, source } = mountPreview()
  const request = select(2, 1)
  expect(preview.accept({ source, origin, data: { ...request, type: 'preview-unavailable' } })).toBe(true)
  expect(preview.accept({ source, origin, data: { ...request, type: 'preview-revoked' } })).toBe(false)
  expect(unavailable.hidden).toBe(false)
  preview.reset()
  preview.request({ forge: 1, type: 'goto', anchor: 'section' }, 0)
  expect(frame.style.opacity).toBe('')
  expect(preview.accept({ source, origin, data: { ...request, type: 'preview-revoked' } })).toBe(false)
  expect(frame.style.opacity).toBe('')
})
