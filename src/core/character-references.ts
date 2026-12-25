// HTMLRewriter exposes source text and attributes without decoding character references.
export function numericReference(entity: string) {
  const hex = entity[1]?.toLowerCase() === 'x'
  const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
    ? '\ufffd'
    : String.fromCodePoint(code)
}

// U+00A0 to U+00FF, in order. HTML also accepts these names without a semicolon.
const latin =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(
    ' ',
  )
const named = new Map([
  ...latin.map((name, at) => [name, String.fromCharCode(0xa0 + at)] as const),
  ...Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    OElig: 'Œ',
    oelig: 'œ',
    ensp: '\u2002',
    emsp: '\u2003',
    thinsp: '\u2009',
    zwnj: '\u200c',
    zwj: '\u200d',
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    sbquo: '‚',
    ldquo: '“',
    rdquo: '”',
    bdquo: '„',
    bull: '•',
    hellip: '…',
    prime: '′',
    lsaquo: '‹',
    rsaquo: '›',
    euro: '€',
    trade: '™',
    larr: '←',
    uarr: '↑',
    rarr: '→',
    darr: '↓',
    harr: '↔',
    minus: '−',
    ne: '≠',
    le: '≤',
    ge: '≥',
    infin: '∞',
    check: '✓',
  }),
])
const bare = new RegExp(
  `&(?:#\\d|#x[\\da-f]|(?:${latin.join('|')}|amp|lt|gt|quot|AMP|LT|GT|QUOT|COPY|REG))`,
  'i',
)

// The text a browser shows for a text node, or null when that is not certain.
export function decodeText(source: string) {
  if (!source.includes('&')) return source
  let certain = true
  const text = source.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][\da-z]*);/gi, (original, entity: string) => {
    if (entity[0] === '#') {
      const value = numericReference(entity)
      // Browsers read these control codes as Windows-1252.
      if (/[\u0080-\u009f]/.test(value)) certain = false
      return value === '&' ? '\0' : value
    }
    const value = named.get(entity)
    if (value === undefined) certain = false
    return value === '&' ? '\0' : (value ?? original)
  })
  // A decoded ampersand never starts another reference.
  return certain && !bare.test(text) ? text.replaceAll('\0', '&') : null
}
