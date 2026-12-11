import { expect, test } from 'vitest'
import { ready, slide } from '../../src/reading-room/browser/wire'

const origin = 'https://read.forge.example'
const source = {}
const event = (data: unknown) => ({ data, origin, source })
const readiness = {
  forge: 1,
  type: 'ready',
  path: 'chapter/résumé.html',
  revision: 1,
  drivable: true,
  keyed: true,
  slides: [{ index: 1, title: 'Chapter', key: 'chapter' }],
  anchors: [{ id: 'notes', title: 'Notes' }],
}

test('readiness accepts canonical Unicode paths but rejects ambiguous document paths and unbounded models', () => {
  expect(ready(event(readiness), origin, source)).toBe(true)
  expect(ready(event({ ...readiness, current: 1, instant: true }), origin, source)).toBe(true)
  expect(ready(event({ ...readiness, instant: false }), origin, source)).toBe(true)
  for (const path of [
    '/',
    '/chapter',
    'edition//chapter',
    'chapter/',
    '../chapter',
    'a/.b',
    'a\\b',
    'a\nb',
  ]) {
    expect(ready(event({ ...readiness, path }), origin, source), JSON.stringify(path)).toBe(false)
  }
  for (const overrides of [
    { revision: 0 },
    { keyed: 1 },
    { drivable: null },
    { current: 0 },
    { current: 2 },
    { current: 1.5 },
    { current: '1' },
    { instant: 'true' },
    { instant: null },
    { slides: [{ index: 1, title: 'Title', key: '' }] },
    { slides: [{ index: 1001, title: 'Title' }] },
    { slides: Array.from({ length: 1001 }, () => ({ index: 1, title: 'Title' })) },
    { anchors: [{ id: '', title: 'Title' }] },
    { anchors: [{ id: 'a', title: 'x'.repeat(201) }] },
  ]) {
    expect(ready(event({ ...readiness, ...overrides }), origin, source)).toBe(false)
  }
})

test('slide reports only count from the bound guest frame and with a valid index and optional key', () => {
  const entry = { forge: 1, type: 'slide', index: 1 }
  expect(slide(event({ ...entry, key: 'chapter' }), origin, source)).toBe(true)
  expect(slide(event(entry), origin, source)).toBe(true)
  expect(slide(event(entry), origin, null)).toBe(false)
  expect(slide(event(entry), origin, {})).toBe(false)
  expect(slide(event(entry), 'https://unrelated.example', source)).toBe(false)
  for (const invalid of [
    null,
    'slide',
    { ...entry, type: 'ready' },
    { ...entry, forge: 2 },
    { ...entry, index: 0 },
    { ...entry, index: '1' },
    { ...entry, key: 1 },
    { ...entry, key: '' },
    { ...entry, key: 'x'.repeat(101) },
  ]) {
    expect(slide(event(invalid), origin, source)).toBe(false)
  }
})
