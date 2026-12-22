import { ArtefactError } from './artefact-error'

// The codes of short links: which ones a link may take, and a random one when none is chosen.
const codePattern = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/
const reservedCodes = [
  'favicon.ico',
  'apple-touch-icon.png',
  'favicon.svg',
  'logo.svg',
  'style.css',
  'robots.txt',
]
const codeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function isShortCode(code: string) {
  return codePattern.test(code) && !reservedCodes.includes(code.toLowerCase())
}

export function checkCode(code: string) {
  if (!isShortCode(code))
    throw new ArtefactError(
      'invalid_input',
      'A code has 1–64 characters from A–Z a–z 0–9 . _ ~ -, starts with a letter or digit, and is not a reserved file name',
    )
}

export function generateCode() {
  let code = ''
  while (code.length < 7) {
    // 248 = 4 × 62: rejecting higher bytes keeps every character equally likely.
    for (const byte of crypto.getRandomValues(new Uint8Array(8)))
      if (byte < 248 && code.length < 7) code += codeAlphabet[byte % 62]
  }
  return code
}
