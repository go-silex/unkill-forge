const documentDestinations = ['document', 'iframe', 'frame', 'embed', 'object', 'fencedframe']

// Only complete Fetch Metadata from the read origin proves that a request is a resource of a page
// already open. Anything ambiguous gets its own decision and never an earlier revision.
export function requestKind(request: Request): 'navigation' | 'resource' | 'ambiguous' {
  const mode = request.headers.get('Sec-Fetch-Mode')
  const dest = request.headers.get('Sec-Fetch-Dest')
  if (mode === 'navigate' || (dest !== null && documentDestinations.includes(dest))) return 'navigation'
  return dest !== null &&
    (mode === 'no-cors' || mode === 'cors' || mode === 'same-origin') &&
    request.headers.get('Sec-Fetch-Site') === 'same-origin'
    ? 'resource'
    : 'ambiguous'
}

export const isServiceWorker = (request: Request) => request.headers.get('Sec-Fetch-Dest') === 'serviceworker'

// A prefetched page would answer a later navigation, and a service worker every later one, without
// a decision of their own.
export const outlivesOpening = (request: Request) =>
  request.headers.has('Sec-Purpose') || isServiceWorker(request)
