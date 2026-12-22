import type { Config } from '../config'
import { openingMs } from '../core/revision-expiry'
import { readCookie, writeCookie } from '../http'
import { isServiceWorker, requestKind } from './request-kind'

// Two cookies answer two questions. An opening's cookie, sent only at its own address, says which
// revision the page there shows. The other says which document this browser loaded last: only that
// one finishes without a new decision. Every page of this origin can learn an address, so knowing
// one proves nothing; loading another page is what ends the exception.
const openingCookie = '__Secure-forge-open-'
const lastCookie = '__Host-forge-last'
const other = 'other'
// A public page can come back from history, or through its service worker, without a request that
// would end the exception. A browser that loaded one keeps none.
const unwatched = 'unwatched'
const recordSeconds = 400 * 24 * 60 * 60

export const openingValues = (request: Request) =>
  (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(openingCookie))
    .map((cookie) => cookie.slice(cookie.indexOf('=') + 1))

export const lastLoaded = (request: Request) => readCookie(request, lastCookie)

function record(response: Response, value: string, seconds: number | null = recordSeconds) {
  response.headers.append('Set-Cookie', writeCookie(lastCookie, value, seconds))
}

// A sign-in starts the record. Until then, what this browser loaded is unknown and nothing is excepted.
export function startRecord(request: Request, response: Response) {
  if (lastLoaded(request) !== unwatched) record(response, other)
  return response
}

export function recordOpening(
  request: Request,
  response: Response,
  { address, operationId, value }: { address: string; operationId: string; value: string },
) {
  response.headers.append(
    'Set-Cookie',
    writeCookie(openingCookie + operationId, value, openingMs / 1000, 'Lax', `/${address}/`),
  )
  const last = lastLoaded(request)
  if (last !== null && last !== unwatched) record(response, value)
}

// Any other published document this response may load as a page.
export function recordDocument(
  request: Request,
  response: Response,
  { authority }: Config,
  isPublic: boolean,
) {
  if (authority.mode !== 'delegated') return
  const last = lastLoaded(request)
  if (isServiceWorker(request)) record(response, unwatched)
  else if (requestKind(request) === 'resource' || last === unwatched) return
  // As long as the history that can restore the page: this browser session.
  else if (isPublic) record(response, unwatched, null)
  else if (last !== null) record(response, other)
}

// The revision a document load shows, for the reading room that frames it.
export function announceRevision(response: Response, revision: number) {
  response.headers.set('Server-Timing', `forge-revision;desc="${revision}"`)
}
