import { base64url } from 'jose'
import type { Runtime } from '../config'
import { canonicalTarget, resolveReadFile } from '../core/artefact-delivery'
import { ArtefactError } from '../core/artefact-error'
import { type ArtefactHead, arrivalId } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import type { BrowserSession } from '../core/index'
import {
  boundRevision,
  decideRead,
  headSettled,
  type Opening,
  openingsAt,
  signOpening,
} from '../core/openings'
import { AuthorityUnavailable } from '../core/operation'
import { artefactPath } from '../core/read-path'
import { openingMs } from '../core/revision-expiry'
import { isDocumentNavigation, readCookie } from '../http'
import { messages } from '../i18n'
import { serveFile } from './file'
import { readSessionCookie, startHandoff } from './handoff'
import { readHeaders, readRedirect } from './headers'
import { announceRevision, lastLoaded, openingValues, recordDocument, recordOpening } from './opening-cookies'
import { notFound, statusPage } from './pages'
import { outlivesOpening, requestKind } from './request-kind'

// A protected opening answers at `/a~<time>.<random>/<slug>/<path>`, as deep as the canonical address
// so that every relative URL keeps its meaning. This address allows nothing and is no secret: it only
// says which of this session's openings a resource belongs to, hence which revision it comes from.
const pinnedPath = /^\/(a~(\d{13})\.[A-Za-z0-9_-]{22})(\/.*)$/
const arrivalMs = 60_000

function pinned(pathname: string) {
  const match = pinnedPath.exec(pathname)
  return match && { address: match[1], openedAt: Number(match[2]), pathname: `/a${match[3]}` }
}

function pin(canonical: string) {
  const random = base64url.encode(crypto.getRandomValues(new Uint8Array(16)))
  return `/a~${Date.now()}.${random}${canonical.slice(2)}`
}

const refused = (status: 401 | 403 | 409) => new Response(null, { status, headers: readHeaders() })

async function currentSession(request: Request, runtime: Runtime) {
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  return current?.fresh ? current.session : null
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
  { address, openedAt }: { address: string; openedAt: number },
  { slug, path, pathname, id }: Document,
) {
  const { config, env } = runtime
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
  const opening = { artefactId, revision, operationId, issuedAt: openedAt }
  const value = await signOpening(config, session, address, opening)
  recordOpening(request, served, { address, operationId, value })
  announceRevision(served, revision)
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
// earlier revision gets nothing rather than a file from this one. Only a request that says it loads a
// page, from a browser without Fetch Metadata, is not asked by one.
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
    const loads = requestKind(request) === 'ambiguous' && isDocumentNavigation(request)
    return { resolved, matches: since === null || loads || (await headSettled(db, head, since)) }
  }
  const { resolved, matches } = await decideRead(runtime, session, 'read.open', { slug, id }, resolve)
  if (resolved.kind === 'not-found') return notFound(runtime.config, request.method === 'HEAD')
  if (resolved.kind === 'slash') return readRedirect(`${url.pathname}/${url.search}`)
  if (!matches) return refused(409)
  const served = await serveFile(request, runtime.env.BLOBS, resolved.file, false, false)
  recordDocument(request, served, runtime.config, false)
  return served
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
  const openings = await openingsAt(runtime.config, session, at.address, openingValues(request))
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
    if (kind === 'navigation') return await loadDocument(request, url, runtime, session, at, wanted)
    const from = await requester(request, url, runtime)
    const asks = from?.address === at.address
    // Another document under this address is not in the opening: it has its own address and rules.
    if (
      document &&
      (asks ? from.id !== id : openings.length > 0 && openings.every((o) => o.artefactId !== id))
    )
      return startOver
    const bound = await boundRevision(runtime, openings, id, lastLoaded(request))
    if (bound.kind === 'ambiguous') return refused(409)
    if (bound.kind === 'none') return await serveDecided(request, url, runtime, session, wanted, at.openedAt)
    if (!(bound.excepted && asks) && document?.visibility !== 'public')
      await decideRead(runtime, session, 'read.open', wanted, async () => {})
    return await serveOpened(request, url, runtime, bound.opening, wanted.path)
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
