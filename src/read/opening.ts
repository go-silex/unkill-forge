import type { Runtime } from '../config'
import { canonicalTarget, resolveReadFile } from '../core/artefact-delivery'
import { ArtefactError } from '../core/artefact-error'
import { readBoundSession } from '../core/handoffs'
import { liveOpening, type Opening, openArtefact } from '../core/openings'
import { AuthorityUnavailable } from '../core/operation'
import { artefactPath } from '../core/read-path'
import { signRead, verifyRead } from '../core/read-signature'
import { isDocumentNavigation, readCookie, writeCookie } from '../http'
import { messages } from '../i18n'
import { serveFile } from './file'
import { readSessionCookie, startHandoff } from './handoff'
import { readHeaders, readRedirect } from './headers'
import { notFound, statusPage } from './pages'

// A protected opening answers at `/a~<reference>/<slug>/<path>`, as deep as the canonical address so
// that every relative URL keeps its meaning. The reference is no credential: it works only with the
// session it was issued to, and only for resources. A navigation there starts over at `/a/`.
const pinnedPrefix = '/a~'
const pinnedPath = /^\/a~([^/]+)(\/.*)$/
const navigationSeconds = 60
const navigationCookie = (reference: string) => `__Host-forge-open-${reference.slice(-43)}`

function pinned(pathname: string) {
  if (!pathname.startsWith(pinnedPrefix)) return null
  const match = pinnedPath.exec(pathname)
  return match && { reference: match[1], pathname: `/a${match[2]}` }
}

const documentDestinations = ['document', 'iframe', 'frame', 'embed', 'object', 'fencedframe']

// Only complete Fetch Metadata from the read origin proves that a request is a resource of a page
// already open. Anything ambiguous gets its own decision and never an earlier revision.
function requestKind(request: Request): 'navigation' | 'resource' | 'ambiguous' {
  const mode = request.headers.get('Sec-Fetch-Mode')
  const dest = request.headers.get('Sec-Fetch-Dest')
  if (mode === 'navigate' || (dest !== null && documentDestinations.includes(dest))) return 'navigation'
  return dest !== null &&
    (mode === 'no-cors' || mode === 'cors' || mode === 'same-origin') &&
    request.headers.get('Sec-Fetch-Site') === 'same-origin'
    ? 'resource'
    : 'ambiguous'
}

// A prefetched page would answer a later navigation, and a service worker every later one, without
// a decision of their own.
function outlivesOpening(request: Request) {
  return request.headers.has('Sec-Purpose') || request.headers.get('Sec-Fetch-Dest') === 'serviceworker'
}

const refused = (status: 401 | 403) => new Response(null, { status, headers: readHeaders() })

async function currentSession(request: Request, runtime: Runtime) {
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  return current?.fresh ? current.session : null
}

// Where a decided document answers, with a cookie that admits its one navigation there. The value is
// signed and never shown to the page, so the address alone, a reload or another tab opens nothing.
export async function openingNavigation({ config }: Runtime, { reference }: Opening, canonical: string) {
  const { pathname } = new URL(`${pinnedPrefix}${reference}${canonical.slice(2)}`, config.readOrigin)
  const proof = await signRead(config, 'read-navigation', `${reference} ${pathname}`)
  return { pathname, cookie: writeCookie(navigationCookie(reference), proof, navigationSeconds) }
}

// A resource of an open page addressed without its reference, such as an absolute URL or an alias of
// the same document: the page or stylesheet that asks for it names the opening.
async function resumedResource(request: Request, url: URL, runtime: Runtime) {
  if (requestKind(request) !== 'resource') return null
  const referrer = URL.parse(request.headers.get('Referer') ?? '')
  const from = referrer?.origin === url.origin ? pinned(referrer.pathname) : null
  const fromSlug = from && artefactPath(from.pathname)?.slug
  const wanted = artefactPath(url.pathname)
  if (!from || !fromSlug || wanted?.path === undefined) return null
  const session = await currentSession(request, runtime)
  const opening = session && (await liveOpening(runtime, session, from.reference, fromSlug))
  if (!opening) return null
  const target = await canonicalTarget(runtime.env.DB, wanted.slug, url.pathname)
  if (target?.id !== opening.artefactId) return null
  const canonical = 'location' in target ? target.location : url.pathname
  const [, , , ...path] = canonical.split('/')
  return readRedirect(`${pinnedPrefix}${opening.reference}/${opening.slug}/${path.join('/')}${url.search}`)
}

// Answers what a protected opening already allows, or null for a request that needs a decision.
export async function continueOpening(request: Request, url: URL, runtime: Runtime) {
  const pin = pinned(url.pathname)
  if (!pin) return resumedResource(request, url, runtime)
  if (outlivesOpening(request)) return refused(403)
  const { config, env } = runtime
  const startOver = readRedirect(pin.pathname + url.search)
  const target = artefactPath(pin.pathname)
  const kind = requestKind(request)
  if (target?.path === undefined || kind === 'ambiguous') return startOver
  const cookie = navigationCookie(pin.reference)
  if (kind === 'navigation') {
    const proof = readCookie(request, cookie)
    const allowed = `${pin.reference} ${url.pathname}`
    if (!proof || !(await verifyRead(config, 'read-navigation', allowed, proof))) return startOver
  }
  const session = await currentSession(request, runtime)
  const opening = session && (await liveOpening(runtime, session, pin.reference, target.slug))
  if (!opening) return startOver
  const found = await resolveReadFile(env.DB, opening.artefactId, opening.revision, target.path)
  if (found.kind === 'slash') return readRedirect(`${url.pathname}/${url.search}`)
  if (found.kind !== 'serve') return notFound(config, request.method === 'HEAD')
  const served = await serveFile(request, env.BLOBS, found.file, false, false)
  if (kind === 'navigation') served.headers.append('Set-Cookie', writeCookie(cookie, '', 0))
  return served
}

export function openingRefusal({ config }: Runtime, error: unknown, head: boolean) {
  if (error instanceof AuthorityUnavailable) {
    const response = statusPage(config, messages(config).unavailable, 503, head)
    response.headers.set('Retry-After', '5')
    return response
  }
  if (error instanceof ArtefactError) return notFound(config, head)
  throw error
}

// One request for a private document without a valid opening: one decision, at the current head.
export async function openProtected(
  request: Request,
  url: URL,
  runtime: Runtime,
  { id, pathname }: { id: string; pathname: string },
) {
  if (outlivesOpening(request)) return refused(403)
  const session = await currentSession(request, runtime)
  if (!session) return isDocumentNavigation(request) ? startHandoff(request, url, runtime) : refused(401)
  const head = request.method === 'HEAD'
  const target = artefactPath(pathname)
  if (target?.path === undefined) return notFound(runtime.config, head)
  const { slug, path } = target
  try {
    const { opening, resolved } = await openArtefact(
      runtime,
      session,
      'read.open',
      { slug, id },
      (db, { id, revision }) => resolveReadFile(db, id, revision, path),
    )
    if (resolved.kind === 'not-found') return notFound(runtime.config, head)
    const kind = requestKind(request)
    // Without proof of a browser navigation or resource, the decision covers this answer alone.
    if (kind === 'ambiguous')
      return resolved.kind === 'serve'
        ? await serveFile(request, runtime.env.BLOBS, resolved.file, false, false)
        : readRedirect(`${pathname}/${url.search}`)
    const canonical = resolved.kind === 'slash' ? `${pathname}/` : pathname
    const { pathname: address, cookie } = await openingNavigation(runtime, opening, canonical)
    return readRedirect(address + url.search, 302, kind === 'navigation' ? cookie : undefined)
  } catch (error) {
    return openingRefusal(runtime, error, head)
  }
}
