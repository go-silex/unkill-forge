import { expect, test } from 'bun:test'
import { readUpload } from './upload-parts.ts'

const boundary = '----formdata-undici-012345678901'
const part = (headers: string[], body: string) =>
  `--${boundary}\r\n${headers.join('\r\n')}\r\n\r\n${body}\r\n`
const upload = (...parts: string[]) => Buffer.from(`${parts.join('')}--${boundary}--\r\n`)
const metadata = part(['Content-Disposition: form-data; name="metadata"'], '{"main_module":"index.js"}')

test('keeps the declared type of a module whose name looks like data', () => {
  const { metadata: parsed, files } = readUpload(
    upload(
      metadata,
      part(
        [
          'Content-Disposition: form-data; name="notes.txt"; filename="notes.txt"',
          'Content-Type: application/javascript+module',
        ],
        'export default 1\r\n--not-the-boundary',
      ),
      part(['Content-Disposition: form-data; name="a%22b%0A"; filename="a%22b%0A"'], 'x'),
    ),
  )
  expect(parsed).toEqual({ main_module: 'index.js' })
  expect(files.map(({ name, type, bytes }) => [name, type, bytes.toString()])).toEqual([
    ['notes.txt', 'application/javascript+module', 'export default 1\r\n--not-the-boundary'],
    ['a"b\n', undefined, 'x'],
  ])
})

test('fails closed outside the undici multipart encoding', () => {
  const file = 'Content-Disposition: form-data; name="index.js"; filename="index.js"'
  for (const body of [
    Buffer.from('no multipart here'),
    upload(metadata, part([file, 'Content-Type: text/javascript', 'X-Extra: 1'], 'x')),
    upload(metadata, part([file, 'Content-Type: text/javascript', 'Content-Type: text/plain'], 'x')),
    upload(metadata, part(['Content-Type: text/plain'], 'x')),
    Buffer.from(metadata),
    Buffer.concat([upload(metadata), Buffer.from('trailing')]),
    upload(metadata, metadata),
  ]) {
    expect(() => readUpload(body)).toThrow(/Wrangler/)
  }
})
