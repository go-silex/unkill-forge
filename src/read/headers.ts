export function readHeaders(isPublic = false, indexable = false): Headers {
  const headers = new Headers({
    'Cache-Control': isPublic ? 'no-cache' : 'private, no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  if (!indexable) headers.set('X-Robots-Tag', 'noindex')
  return headers
}

export function readRedirect(location: string, status = 302, cookie?: string) {
  const headers = readHeaders()
  headers.set('Location', location)
  if (cookie) headers.set('Set-Cookie', cookie)
  return new Response(null, { status, headers })
}
