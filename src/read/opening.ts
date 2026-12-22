import { base64url } from 'jose'
import type { Runtime } from '../config'
import { canonicalTarget, resolveReadFile } from '../core/artefact-delivery'
import { ArtefactError } from '../core/artefact-error'
import { type ArtefactHead, arrivalId } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import type { BrowserSession } from '../core/index'
import {
  decideRead,
  headSettled,
  type Opening,
  openingLives,
  signOpening,
  verifyOpening,
} from '../core/openings'
import { AuthorityUnavailable } from '../core/operation'
import { artefactPath } from '../core/read-path'
import { openingMs } from '../core/revision-expiry'
import { isDocumentNavigation, readCookie, writeCookie } from '../http'
import { messages } from '../i18n'
import { serveFile } from './file'
import { readSessionCookie, startHandoff } from './handoff'
import { readHeaders, readRedirect } from './headers'
import { notFound, statusPage } from './pages'

// A protected opening answers at `/a~<time>.<random>/<slug>/<path>`, as deep as the canonical address
// so that every relative URL keeps its meaning. This address allows nothing: loading a document there
// takes a decision, whose signed cookie then admits the resources of that document alone.
const pinnedPath = /^\/(a~(\d{13})\.[A-Za-z0-9_-]{22})(\/.*)$/
const arrivalMs = 60_000
const openingCookie = '__Secure-forge-open-'

function pinned(pathname: string) {
  const match = pinnedPath.exec(pathname)
  return match && { address: match[1], openedAt: Number(match[2]), pathname: `/a${match[3]}` }
}

function pin(canonical: string) {
  const random = base64url.encode(crypto.getRandomValues(new Uint8Array(16)))
  return `/a~${Date.now()}.${random}${canonical.slice(2)}`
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

const refused = (status: 401 | 403 | 409) => new Response(null, { status, headers: readHeaders() })

async function currentSession(request: Request, runtime: Runtime) {
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  return current?.fresh ? current.session : null
}

// Every opening decided at this address: two when two loads of it raced, each with its own decision.
async function openingsAt(request: Request, { config }: Runtime, session: BrowserSession, address: string) {
  const values = (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(openingCookie))
    .map((cookie) => cookie.slice(cookie.indexOf('=') + 1))
  const openings = await Promise.all(values.map((value) => verifyOpening(config, session, address, value)))
  return openings.filter((opening) => opening !== null)
}

// The document whose page or stylesheet asks, with the address of its opening when it has one.
async function requester(request: Request, url: URL, { env }: Runtime) {
  const referrer = URL.parse(request.headers.get('Referer') ?? '')
  if (referrer?.origin !== url.origin) return null
  const at = pinned(referrer.pathname)
  const pathname = at?.pathname ?? referrer.pathname
  const slug = artefactPath(pathname)?.slug
  const document = slug && (await canonicalTarget(env.DB, slug, pathname))
  return document ? { id: document.id, address: at?.address } : null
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

type Document = { slug: string; path: string; pathname: string; id: string }

// Loads a document at a fresh address: the one decision of this opening, at the current head.
async function loadDocument(
  request: Request,
  url: URL,
  runtime: Runtime,
  session: BrowserSession,
  address: string,
  { slug, path, pathname, id }: Document,
) {
  const { config, env } = runtime
  const decidedAt = Date.now()
  const { artefactId, revision, operationId, resolved } = await decideRead(
    runtime,
    session,
    'read.open',
    { slug, id },
    async (db, head, operation) => ({
      artefactId: head.id,
      revision: head.revision,
      operationId: operation,
      resolved: await resolveReadFile(db, head.id, head.revision, path),
    }),
  )
  if (resolved.kind === 'slash') return readRedirect(`${pin(pathname)}/${url.search}`)
  if (resolved.kind !== 'serve') return notFound(config, request.method === 'HEAD')
  const served = await serveFile(request, env.BLOBS, resolved.file, false, false)
  if (request.method === 'HEAD') return served
  const value = await signOpening(config, session, address, { artefactId, revision, operationId, decidedAt })
  const name = openingCookie + operationId
  served.headers.append('Set-Cookie', writeCookie(name, value, openingMs / 1000, 'Lax', `/${address}/`))
  return served
}

async function serveOpened(
  request: Request,
  url: URL,
  { config, env }: Runtime,
  open: Opening,
  path: string,
) {
  const found = await resolveReadFile(env.DB, open.artefactId, open.revision, path)
  if (found.kind === 'slash') return readRedirect(`${url.pathname}/${url.search}`)
  if (found.kind !== 'serve') return notFound(config, request.method === 'HEAD')
  return serveFile(request, env.BLOBS, found.file, false, false)
}

// A file no opening accounts for: its own decision, at the current head. A page that may show an
// earlier revision gets nothing rather than a file from this one.
async function serveDecided(
  request: Request,
  url: URL,
  runtime: Runtime,
  session: BrowserSession,
  { slug, path, id }: Document,
  since: number | null,
) {
  const resolve = async (db: D1Database, head: ArtefactHead) => {
    const resolved = await resolveReadFile(db, head.id, head.revision, path)
    const page = resolved.kind === 'serve' && /^text\/html\s*(?:;|$)/i.test(resolved.file.type)
    const matches =
      since === null || (page && requestKind(request) === 'ambiguous') || (await headSettled(db, head, since))
    return { resolved, matches }
  }
  const { resolved, matches } = await decideRead(runtime, session, 'read.open', { slug, id }, resolve)
  if (resolved.kind === 'not-found') return notFound(runtime.config, request.method === 'HEAD')
  if (resolved.kind === 'slash') return readRedirect(`${url.pathname}/${url.search}`)
  return matches ? serveFile(request, runtime.env.BLOBS, resolved.file, false, false) : refused(409)
}

// Answers at the address of an opening, or null for any other request.
export async function pinnedRead(request: Request, url: URL, runtime: Runtime) {
  const at = pinned(url.pathname)
  if (!at) return url.pathname.startsWith('/a~') ? notFound(runtime.config, request.method === 'HEAD') : null
  if (outlivesOpening(request)) return refused(403)
  const startOver = readRedirect(at.pathname + url.search)
  const target = artefactPath(at.pathname)
  const kind = requestKind(request)
  if (target?.path === undefined || kind === 'ambiguous') return startOver
  const session = await currentSession(request, runtime)
  if (!session) return kind === 'navigation' ? startOver : refused(401)
  const { slug, path } = target
  const document = await canonicalTarget(runtime.env.DB, slug, at.pathname)
  const openings = await openingsAt(request, runtime, session, at.address)
  if (kind === 'navigation') {
    // A used or old address is a reload, history, or a copy: it starts over at a new one.
    const age = Date.now() - at.openedAt
    if (openings.length > 0 || age < 0 || age > arrivalMs || document?.visibility === 'public')
      return startOver
  }
  const id = document?.id ?? (await arrivalId(runtime.env.DB, slug))
  const wanted = { slug, path, pathname: at.pathname, id }
  try {
    if (document && 'location' in document) {
      // The old slug of a renamed document: its resources stay in the opening, a load moves on.
      const moved = artefactPath(document.location)
      if (moved?.path === undefined) return notFound(runtime.config, request.method === 'HEAD')
      Object.assign(wanted, { slug: moved.slug, path: moved.path, pathname: document.location })
      if (kind === 'navigation')
        return await decideRead(runtime, session, 'read.open', wanted, async () =>
          readRedirect(document.location + url.search),
        )
    }
    if (kind === 'navigation') return await loadDocument(request, url, runtime, session, at.address, wanted)
    const from = await requester(request, url, runtime)
    const [opening] = openings
    if (
      openings.length === 1 &&
      from?.address === at.address &&
      opening.artefactId === document?.id &&
      (await openingLives(runtime, opening))
    )
      return await serveOpened(request, url, runtime, opening, wanted.path)
    return await serveDecided(request, url, runtime, session, wanted, at.openedAt)
  } catch (error) {
    return openingRefusal(runtime, error, request.method === 'HEAD')
  }
}

// A canonical address that is not public. `id` is null when it names nothing: a signed-in reader then
// gets the answers of a document they may not read, and anyone else the ordinary 404.
export async function openProtected(
  request: Request,
  url: URL,
  runtime: Runtime,
  { id, pathname }: { id: string | null; pathname: string },
) {
  const head = request.method === 'HEAD'
  const session = await currentSession(request, runtime)
  if (!session && id === null) return notFound(runtime.config, head)
  if (outlivesOpening(request)) return refused(403)
  if (!session) return isDocumentNavigation(request) ? startHandoff(request, url, runtime) : refused(401)
  const kind = requestKind(request)
  // The address is new and decides nothing; the load it leads to does.
  if (kind === 'navigation') return readRedirect(pin(url.pathname) + url.search)
  const target = artefactPath(pathname)
  if (target?.path === undefined) return notFound(runtime.config, head)
  const { slug, path } = target
  const from = await requester(request, url, runtime)
  // An absolute URL or an alias of the document that asks joins its opening.
  if (kind === 'resource' && from?.address && from.id === id)
    return readRedirect(`/${from.address}${pathname.slice(2)}${url.search}`)
  const wanted = { slug, path, pathname, id: id ?? (await arrivalId(runtime.env.DB, slug)) }
  // Another document's page mixes nothing. An unknown page may be any opening still alive.
  const since = from && from.id !== id ? null : Date.now() - openingMs
  try {
    return await serveDecided(request, url, runtime, session, wanted, since)
  } catch (error) {
    return openingRefusal(runtime, error, head)
  }
}
