import { readForm, writeCookie } from './http'

const preferenceMaxAge = 365 * 24 * 60 * 60
// Allow the base64url read-handoff continuation and its enclosing sign-in URL.
const maxBrowserReturnLength = 16_384

function localReturn(value: string | null, origin: string): string | null {
  if (
    !value ||
    value.length > maxBrowserReturnLength ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\s\p{Cc}]/u.test(value)
  )
    return null
  if (/\\|%5c/i.test(value.split(/[?#]/, 1)[0])) return null
  const target = URL.parse(value, origin)
  // Validate the normalized pathname, including encoded leading separators, not the query.
  if (!target || target.origin !== origin || /^\/(?:\/|%(?:25)*(?:2f|5c))/i.test(target.pathname)) return null
  return target.pathname + target.search + target.hash
}

type Preference = {
  field: string
  cookie: string
  accepts: (value: string) => boolean
  clearValue?: string
}

// These cookies change presentation only, even when set by read-origin artefacts.
export async function setBrowserPreference(
  request: Request,
  origin: string,
  headers: Headers,
  preference: Preference,
  resolveConsent?: (token: string) => Promise<string | null>,
): Promise<Response> {
  if (request.method !== 'POST') {
    headers.set('Allow', 'POST')
    return new Response(null, { status: 405, headers })
  }
  if (request.headers.get('Origin') !== origin) return new Response(null, { status: 403, headers })
  const fields = await readForm(request)
  const value = fields?.get(preference.field) ?? null
  if (!fields || value === null || !preference.accepts(value))
    return new Response(null, { status: 400, headers })
  const consent = fields.get('consent')
  let location: string | null
  if (consent !== null) {
    location = resolveConsent && !fields.has('return') ? await resolveConsent(consent) : null
  } else {
    // The Manage shell uses its same-origin referrer rather than echoing query values in HTML.
    const referer = request.headers.get('Referer')
    const fromPage = referer?.startsWith(`${origin}/`) ? referer.slice(origin.length) : null
    location = localReturn(fields.get('return') ?? fromPage, origin)
  }
  if (!location) return new Response(null, { status: 400, headers })
  const clear = value === preference.clearValue
  headers.set('Set-Cookie', writeCookie(preference.cookie, clear ? '' : value, clear ? 0 : preferenceMaxAge))
  headers.set('Location', location)
  return new Response(null, { status: 303, headers })
}
