import { base64url } from 'jose'
import type { Runtime } from '../config'
import { canonicalTarget, type ResolvedFile, resolveReadFile } from '../core/artefact-delivery'
import { ArtefactError } from '../core/artefact-error'
import { type ArtefactHead, arrivalId } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import type { BrowserSession } from '../core/index'
import {
  boundAnswer,
  decideRead,
  deletionCount,
  headSettled,
  openingsAt,
  signOpening,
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
import { outlivesOpening, requestKind } from './request-kind'

// A protected opening answers at `/a~<time>.<random>.<slug>/<slug>/<path>`, as deep as the canonical
// address so that every relative URL keeps its meaning. This address allows nothing and is no secret: it
// only says which of this session's openings a resource belongs to, and which document was opened there.
const pinnedPath = /^\/(a~(\d{13})\.[A-Za-z0-9_-]{22}\.([a-z0-9-]{1,64}))(\/.*)$/
const openingCookie = '__Secure-forge-open-'
const arrivalMs = 60_000

function pinned(pathname: string) {
  const match = pinnedPath.exec(pathname)
  return match && { address: match[1], openedAt: Number(match[2]), slug: match[3], pathname: `/a${match[4]}` }
}

function pin(canonical: string) {
  const random = base64url.encode(crypto.getRandomValues(new Uint8Array(16)))
  return `/a~${Date.now()}.${random}.${canonical.split('/')[2]}${canonical.slice(2)}`
}

const openingValues = (request: Request) =>
  (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(openingCookie))
    .map((cookie) => cookie.slice(cookie.indexOf('=') + 1))

// The revision a document load shows, for the reading room that frames it.
export function announceRevision(response: Response, revision: number) {
  response.headers.set('Server-Timing', `forge-revision;desc="${revision}"`)
}

const refused = (status: 401 | 403 | 409) => new Response(null, { status, headers: readHeaders() })

async function currentSession(request: Request, runtime: Runtime) {
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  return current?.fresh ? current.session : null
}

// The address of the page or stylesheet that says it asks. Any page of this origin can choose it, so it
// only routes a request or explains a refusal; it never allows anything.
function referrerPath(request: Request, url: URL) {
  const referrer = URL.parse(request.headers.get('Referer') ?? '')
  return referrer?.origin === url.origin ? referrer.pathname : null
}

async function documentAt({ env }: Runtime, pathname: string) {
  const slug = artefactPath(pathname)?.slug
  return slug === undefined ? null : canonicalTarget(env.DB, slug, pathname)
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
  const deletions = await deletionCount(env.DB, id)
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
  const opening = { artefactId, revision, deletions, operationId, issuedAt: openedAt }
  const value = await signOpening(config, session, address, opening)
  served.headers.append(
    'Set-Cookie',
    writeCookie(openingCookie + operationId, value, openingMs / 1000, 'Lax', `/${address}/`),
  )
  announceRevision(served, revision)
  return served
}

function serveOpened(request: Request, url: URL, { config, env }: Runtime, found: ResolvedFile) {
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
  const loads = requestKind(request) === 'ambiguous' && isDocumentNavigation(request)
  const resolve = async (db: D1Database, head: ArtefactHead) => ({
    revision: head.revision,
    resolved: await resolveReadFile(db, head.id, head.revision, path),
    matches: since === null || loads || (await headSettled(db, head.id, since)),
  })
  const { revision, resolved, matches } = await decideRead(
    runtime,
    session,
    'read.open',
    { slug, id },
    resolve,
  )
  if (resolved.kind === 'not-found') return notFound(runtime.config, request.method === 'HEAD')
  if (resolved.kind === 'slash') return readRedirect(`${url.pathname}/${url.search}`)
  if (!matches) return refused(409)
  const served = await serveFile(request, runtime.env.BLOBS, resolved.file, false, false)
  if (loads) announceRevision(served, revision)
  return served
}

// An alias is a redirect to its document's address, sent only to a reader allowed there: until that
// decision, only the address asked for shapes the answer, so an alias says no more than a missing slug.
// It is no decision for the address it leads to.
function followAlias(runtime: Runtime, session: BrowserSession, id: string, alias: string, to: string) {
  const document = { slug: alias.split('/')[2], id }
  return decideRead(runtime, session, 'read.open', document, async () => readRedirect(to))
}

// Answers at the address of an opening, or null for any other request.
export async function pinnedRead(request: Request, url: URL, runtime: Runtime) {
  const at = pinned(url.pathname)
  const { config, env } = runtime
  const head = request.method === 'HEAD'
  if (!at) return url.pathname.startsWith('/a~') ? notFound(config, head) : null
  if (outlivesOpening(request)) return refused(403)
  const startOver = readRedirect(at.pathname + url.search)
  const target = artefactPath(at.pathname)
  const kind = requestKind(request)
  if (target?.path === undefined || kind === 'ambiguous') return startOver
  const { slug, path } = target
  const document = await canonicalTarget(env.DB, slug, at.pathname)
  const isPublic = document?.visibility === 'public'
  const session = await currentSession(request, runtime)
  const openings = session ? await openingsAt(config, session, at.address, openingValues(request)) : []
  const id = document?.id ?? (await arrivalId(env.DB, slug))
  const wanted = { slug, path, pathname: at.pathname, id }
  const alias = document && 'location' in document ? document.location : null
  try {
    if (kind === 'navigation') {
      // A used or old address is a reload, history, or a copy: it starts over at a new one.
      const age = Date.now() - at.openedAt
      if (!session || openings.length > 0 || age < 0 || age > arrivalMs || isPublic) return startOver
      if (alias) return await followAlias(runtime, session, id, alias, alias + url.search)
      return await loadDocument(request, url, runtime, session, at, wanted)
    }
    // A resource stays under this address, where the opening's cookie answers.
    const moved = alias && `/${at.address}${alias.slice(2)}${url.search}`
    const bound = await boundAnswer(runtime, openings, id, async (revision) =>
      moved ? { kind: 'moved' as const, location: moved } : resolveReadFile(env.DB, id, revision, path),
    )
    if (bound === 'ambiguous') return refused(409)
    if (bound?.kind === 'moved') return readRedirect(bound.location)
    if (bound) return await serveOpened(request, url, runtime, bound)
    // Only a document opened here has a page that may show an earlier revision. A signed opening, even
    // ended, or the slug of the address names one. Neither proves that no other document has a page
    // here: another session's openings do not show, and the slug can change hands. So each only adds
    // the revision check, and allows nothing.
    const own =
      at.slug === slug ||
      openings.some(({ artefactId }) => artefactId === id) ||
      (await documentAt(runtime, `/a/${at.slug}/`))?.id === id
    // A public file needs no actor, so neither an ended session nor an outage withholds it.
    if (isPublic) return !own || (await headSettled(env.DB, id, at.openedAt)) ? startOver : refused(409)
    if (!session) return refused(401)
    if (alias && moved) return await followAlias(runtime, session, id, alias, moved)
    return await serveDecided(request, url, runtime, session, wanted, own ? at.openedAt : null)
  } catch (error) {
    return openingRefusal(runtime, error, head)
  }
}

// A canonical address that is not public; `pathname` differs from it for an alias. `id` is null when it
// names nothing: a signed-in reader then gets the answers of a document they may not read, and anyone
// else the ordinary 404.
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
  const target = artefactPath(url.pathname)
  if (target?.path === undefined) return notFound(runtime.config, head)
  const { slug, path } = target
  const from = referrerPath(request, url)
  const opened = from === null ? null : pinned(from)
  // An absolute URL or an alias may belong to the opening of the page that asks. Its cookie answers only
  // there, so every document, readable, refused or missing, takes the same way.
  if (kind === 'resource' && opened)
    return readRedirect(`/${opened.address}${url.pathname.slice(2)}${url.search}`)
  // Another document's page mixes nothing. An unknown page may be any opening still alive.
  const asking = from === null ? null : await documentAt(runtime, opened?.pathname ?? from)
  const since = asking && asking.id !== id ? null : Date.now() - openingMs
  try {
    if (id !== null && pathname !== url.pathname)
      return await followAlias(runtime, session, id, pathname, pathname + url.search)
    const wanted = { slug, path, pathname, id: id ?? (await arrivalId(runtime.env.DB, slug)) }
    return await serveDecided(request, url, runtime, session, wanted, since)
  } catch (error) {
    return openingRefusal(runtime, error, head)
  }
}
