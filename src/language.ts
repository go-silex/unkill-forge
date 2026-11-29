import { setBrowserPreference } from './browser-preference'
import { readCookie } from './http'
import type { Locale } from './i18n'

export const languagePath = '/_forge/language'
const preference = '__Host-forge-language'
const languageRange =
  /^[ \t]*(en|fr)(?:-[a-z0-9]{1,8})*[ \t]*(?:;[ \t]*q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?[ \t]*$/i

function isLocale(value: string | null): value is Locale {
  return value === 'en' || value === 'fr'
}

export function visitorLocale(request: Request, fallback: Locale): Locale {
  const cookie = readCookie(request, preference)
  if (isLocale(cookie)) return cookie

  let best = fallback
  let quality = 0
  for (const range of request.headers.get('Accept-Language')?.split(',') ?? []) {
    const match = languageRange.exec(range)
    if (!match) continue
    const weight = match[2] === undefined ? 1 : Number(match[2])
    if (weight <= quality) continue
    best = match[1].toLowerCase() === 'fr' ? 'fr' : 'en'
    quality = weight
    if (weight === 1) break
  }
  return best
}

const browserPreference = { field: 'language', cookie: preference, accepts: isLocale }

export function setLanguage(
  request: Request,
  origin: string,
  headers: Headers,
  resolveConsent?: (token: string) => Promise<string | null>,
): Promise<Response> {
  return setBrowserPreference(request, origin, headers, browserPreference, resolveConsent)
}
