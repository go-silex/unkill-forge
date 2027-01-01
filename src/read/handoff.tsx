import { base64url } from 'jose'
import type { Runtime } from '../config'
import { handoffChallenge, readBoundSession, redeemHandoff, validHandoffState } from '../core/handoffs'
import { randomSecret } from '../core/index'
import { maxReadReturnLength, readReturnPath } from '../core/read-path'
import { verifyRead } from '../core/read-signature'
import { readBoundedBody, readCookie, writeCookie } from '../http'
import { messages } from '../i18n'
import { roomContinuation, sessionHintParam } from '../reading-room/paths'
import { readHeaders, readRedirect } from './headers'
import { handoffStatus } from './pages'

const stateCookie = '__Host-forge-state'
export const readSessionCookie = '__Host-forge'
export const handoffCallback = '/_forge/session'
// Form encoding can triple the bounded return value; leave room for the fixed handoff fields.
const handoffBodyLimit = 32 * 1024

export async function startHandoff(request: Request, url: URL, runtime: Runtime) {
  const current = readCookie(request, stateCookie)
  const browser = validHandoffState(current) ? current : randomSecret()
  const nonce = randomSecret()
  const target = new URL('/auth/handoff', runtime.config.manageOrigin)
  const { pathname, search } = url
  const returnPath = pathname.length + search.length <= maxReadReturnLength ? pathname + search : pathname
  target.search = new URLSearchParams({
    return: base64url.encode(returnPath),
    state: await handoffChallenge(browser, nonce),
    nonce,
  }).toString()
  return readRedirect(target.href, 302, writeCookie(stateCookie, browser, 600, 'None'))
}

// The reading room's round trip. The handoff is spared only when this browser's read cookie already
// holds the session Manage is using: after a change of account, the old one may still be valid here.
export async function startRoomSession(request: Request, url: URL, runtime: Runtime) {
  const { config } = runtime
  const hints = url.searchParams.getAll(sessionHintParam)
  // `searchParams.delete` would encode the other parameters again, and could lengthen them past the limit
  // of a return path.
  if (hints.length > 0)
    url.search = url.search
      .slice(1)
      .split('&')
      .filter((part) => !new URLSearchParams(part).has(sessionHintParam))
      .join('&')
  const room = roomContinuation(url.pathname + url.search, config.manageOrigin)
  if (room && hints.length === 1) {
    const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
    if (current?.fresh && (await verifyRead(config, 'session-hint', current.session.idHash, hints[0])))
      return readRedirect(room)
  }
  return startHandoff(request, url, runtime)
}

export async function completeHandoff(request: Request, runtime: Runtime) {
  const { config } = runtime
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim() !== 'application/x-www-form-urlencoded') {
    return handoffStatus(config, messages(config).notFound, 404)
  }
  const body = await readBoundedBody(request, handoffBodyLimit)
  if (body === null) return new Response(null, { status: 413, headers: readHeaders() })
  const fields = new URLSearchParams(new TextDecoder().decode(body))
  const result = await redeemHandoff(
    runtime,
    fields.get('code'),
    fields.get('state'),
    fields.get('nonce'),
    readCookie(request, stateCookie),
  )
  if (!result) return handoffStatus(config, messages(config).notFound, 404)
  if (result.kind === 'retry') {
    const path = readReturnPath(fields.get('return'), config.readOrigin)
    const text = messages(config).read
    return handoffStatus(
      config,
      text.incomplete,
      400,
      false,
      path && (
        <p>
          <a href={path}>{text.retry}</a>
        </p>
      ),
    )
  }
  const target = roomContinuation(result.path, config.manageOrigin) ?? result.path
  return readRedirect(target, 303, writeCookie(readSessionCookie, result.cookie, result.maxAge))
}
