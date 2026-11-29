import { expect, test } from 'bun:test'
import { assertUnambiguousJson } from './strict-json.ts'

const check = (text: string) => () => assertUnambiguousJson(text, 'file.json')

test('accepts strict JSON with trailing commas and the same key in different objects', () => {
  expect(
    check('{ "a": { "a": [1, -2.5e3, true, false, null, "/\\"", { "a": {} }], }, "b": [], }'),
  ).not.toThrow()
})

test('refuses repeated keys, including escaped spellings of the same key', () => {
  expect(check('{ "scripts": {}, "x": 1, "scripts": { "postinstall": "x" } }')).toThrow(
    /repeats the key "scripts"/,
  )
  expect(check('{ "a": { "b\\u0061": 1, "ba": 2 } }')).toThrow(/repeats the key "ba"/)
})

test('refuses syntax beyond strict JSON instead of guessing how Bun reads it', () => {
  for (const text of [
    "{ 'a': 1 }",
    '{ "a": 1, \'a\': 2 }',
    '{ a: 1 }',
    '{ "a": 1 // note\n }',
    '{ "a": 1 /* note */ }',
    '{ "a": Infinity }',
    '{ "a": "unterminated }',
  ]) {
    expect(check(text), text).toThrow(/file.json has (syntax|an object key) the checks cannot read/)
  }
})
