// JSON.parse silently keeps the last of two equal keys, so one text could say two things. Compares the
// keys written, one for each colon outside a string, with those it kept. `text` is valid JSON.
export function repeatsJsonKey(text: string): boolean {
  let written = 0
  let quoted = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '"') quoted = !quoted
    else if (quoted && char === '\\') at++
    else if (!quoted && char === ':') written++
  }
  // The reviver also visits the root, under one key more.
  let kept = -1
  JSON.parse(text, function (this: unknown, _key, value) {
    if (!Array.isArray(this)) kept++
    return value
  })
  return written !== kept
}
