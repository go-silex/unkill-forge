export interface UploadFile {
  name: string
  type: string | undefined
  bytes: Buffer
}

const crlf = '\r\n'
// undici's FormData encoder escapes these characters in names and filenames.
const decodeName = (value: string) => value.replace(/%0A/gi, '\n').replace(/%0D/gi, '\r').replace(/%22/g, '"')

/**
 * Reads the multipart upload Wrangler writes with `--outfile`, as encoded by undici's FormData.
 * Keeps each part's declared Content-Type: Bun's FormData parser infers it from the file name.
 * Anything outside that encoding fails closed.
 */
export function readUpload(bytes: Buffer) {
  const boundary = /^--([^\r\n]+)\r\n/.exec(bytes.subarray(0, 256).toString())?.[1]
  if (!boundary) throw new Error('Wrangler did not produce a multipart upload inventory')
  const delimiter = Buffer.from(`--${boundary}`)
  const fields = new Map<string, string>()
  const files: UploadFile[] = []
  let position = 0
  while (true) {
    if (!bytes.subarray(position, position + delimiter.length).equals(delimiter)) {
      throw new Error('Wrangler upload has a malformed multipart delimiter')
    }
    position += delimiter.length
    const next = bytes.subarray(position, position + 2).toString()
    if (next === '--') {
      if (!bytes.subarray(position + 2).equals(Buffer.from(crlf))) {
        throw new Error('Wrangler upload has data after the closing multipart delimiter')
      }
      return { metadata: JSON.parse(fields.get('metadata') ?? 'null'), files }
    }
    const headersEnd = bytes.indexOf(`${crlf}${crlf}`, position)
    const bodyEnd = bytes.indexOf(`${crlf}--${boundary}`, headersEnd)
    if (next !== crlf || headersEnd === -1 || bodyEnd === -1) {
      throw new Error('Wrangler upload has a malformed multipart part')
    }
    let name: string | undefined
    let filename: string | undefined
    let type: string | undefined
    for (const header of bytes
      .subarray(position + 2, headersEnd)
      .toString()
      .split(crlf)) {
      const disposition = /^content-disposition: form-data; name="([^"]*)"(?:; filename="([^"]*)")?$/i.exec(
        header,
      )
      const contentType = /^content-type: (.+)$/i.exec(header)
      if (disposition && name === undefined) {
        name = decodeName(disposition[1] ?? '')
        filename = disposition[2] === undefined ? undefined : decodeName(disposition[2])
      } else if (contentType && type === undefined) type = contentType[1]
      else throw new Error(`Wrangler upload has an unexpected multipart header: ${header}`)
    }
    if (name === undefined) throw new Error('Wrangler upload has a multipart part without a name')
    const body = bytes.subarray(headersEnd + 4, bodyEnd)
    if (filename === undefined) {
      if (fields.has(name)) throw new Error(`Wrangler upload repeats the field ${name}`)
      fields.set(name, body.toString())
    } else files.push({ name, type, bytes: body })
    position = bodyEnd + 2
  }
}
