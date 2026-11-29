// Strict JSON tokens plus the trailing commas Bun writes. Anything else (comments, single quotes,
// unquoted keys) is syntax Bun's parser accepts and these checks would have to guess at.
const token = /\s+|[{}[\],:]|"(?:[^"\\]|\\.)*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y

/**
 * Rejects JSON that Bun could read differently from `JSON.parse` and `Bun.JSONC.parse`: Bun reads the
 * first of repeated keys while those parsers keep the last, and Bun accepts syntax beyond strict JSON.
 */
export function assertUnambiguousJson(text: string, file: string) {
  const scopes: (Set<string> | undefined)[] = []
  let expectKey = false
  token.lastIndex = 0
  while (token.lastIndex < text.length) {
    const offset = token.lastIndex
    const value = token.exec(text)?.[0]
    if (value === undefined) throw new Error(`${file} has syntax the checks cannot read at offset ${offset}`)
    if (/^\s/.test(value)) continue
    const keys = scopes.at(-1)
    if (expectKey && value !== '}') {
      if (!keys || !value.startsWith('"')) {
        throw new Error(`${file} has an object key the checks cannot read at offset ${offset}`)
      }
      const key = JSON.parse(value) as string
      if (keys.has(key)) throw new Error(`${file} repeats the key ${JSON.stringify(key)}`)
      keys.add(key)
    }
    expectKey = false
    if (value === '{') {
      scopes.push(new Set())
      expectKey = true
    } else if (value === '[') scopes.push(undefined)
    else if (value === '}' || value === ']') scopes.pop()
    else if (value === ',') expectKey = scopes.at(-1) !== undefined
  }
}
