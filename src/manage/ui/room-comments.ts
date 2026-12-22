import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import type { BrowserSession } from '../../core'
import { type Actor, isDelegated } from '../../core/actor-projection'
import { ArtefactError, CommentRateLimitError } from '../../core/artefact-error'
import { artefactSlug, liveHead } from '../../core/artefact-head'
import {
  addCommentInput,
  deleteCommentInput,
  listCommentsInput,
  replyCommentInput,
  setCommentStatusInput,
} from '../../core/comment-input'
import {
  addComment,
  deleteComment,
  editComment,
  replyComment,
  setCommentStatus,
} from '../../core/comment-writes'
import { listComments, missingCommentPaths } from '../../core/comments'
import { sessionRuntime } from '../../core/mcp-authority'
import { AuthorityUnavailable, runDocumentOperation } from '../../core/operation'
import { formBodyLimit, readBoundedBody } from '../../http'
import { roomPath } from '../../reading-room/paths'
import { authenticateBrowser } from '../login'

export const roomComments = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const statuses = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  invalid_input: 400,
  too_large: 413,
  rate_limited: 429,
} as const
type Code = keyof typeof statuses

const noSlug = { slug: true } as const
const roomAction = z.discriminatedUnion('action', [
  addCommentInput.omit(noSlug).extend({ action: z.literal('add') }),
  replyCommentInput.omit(noSlug).extend({ action: z.literal('reply') }),
  replyCommentInput.omit(noSlug).extend({ action: z.literal('edit') }),
  setCommentStatusInput.omit(noSlug).extend({ action: z.literal('status') }),
  deleteCommentInput.omit(noSlug).extend({ action: z.literal('delete') }),
])
const listFilters: Record<string, true> = { status: true, slide: true, scope: true, cursor: true }
const levels = ['reader', 'editor', 'manager'] as const

function failure(code: Code) {
  return Response.json({ error: code }, { status: statuses[code] })
}

function listInput(url: URL, slug: string) {
  const fields: Record<string, string | number> = { slug }
  for (const [name, value] of url.searchParams) {
    if (!Object.hasOwn(listFilters, name) || Object.hasOwn(fields, name)) return null
    // A query string has no types: a slide filter of digits is a position, anything else a key.
    fields[name] = name === 'slide' && /^[0-9]+$/.test(value) ? Number(value) : value
  }
  const parsed = listCommentsInput.safeParse(fields)
  return parsed.success ? parsed.data : null
}

async function list(
  db: D1Database,
  actor: Actor,
  input: z.output<typeof listCommentsInput>,
  expectedId: string,
) {
  const page = await listComments(db, actor, input, expectedId)
  const artefact = await liveHead(db, actor, input.slug, 'reader', expectedId)
  const affiliation = isDelegated(actor) ? actor.delegated.affiliation : actor.affiliation
  return Response.json({
    ...page,
    viewer: { id: actor.id, affiliation, access: levels[artefact.rank - 1] },
    missingPaths: await missingCommentPaths(db, artefact, page.threads),
  })
}

type RoomAction = z.output<typeof roomAction>

async function readAction(request: Request): Promise<RoomAction | Response> {
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
  if (type !== 'application/json') return failure('invalid_input')
  const bytes = await readBoundedBody(request, formBodyLimit)
  if (!bytes) return failure('too_large')
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    return failure('invalid_input')
  }
  const parsed = roomAction.safeParse(body)
  if (!parsed.success) return failure('invalid_input')
  return parsed.data
}

function write(db: D1Database, actor: Actor, slug: string, input: RoomAction, expectedId: string) {
  switch (input.action) {
    case 'add': {
      const { body, target, scope } = input
      return addComment(db, actor, { slug, body, target, scope }, expectedId)
    }
    case 'reply':
      return replyComment(db, actor, { slug, id: input.id, body: input.body }, expectedId)
    case 'edit':
      return editComment(db, actor, { slug, id: input.id, body: input.body }, expectedId)
    case 'status':
      return setCommentStatus(db, actor, { slug, id: input.id, status: input.status }, expectedId)
    case 'delete':
      return deleteComment(db, actor, { slug, id: input.id }, expectedId)
  }
}

roomComments.on(['GET', 'POST'], '/view/:slug/comments', async (c) => {
  const url = new URL(c.req.url)
  const slug = c.req.param('slug')
  if (!artefactSlug.test(slug) || url.pathname !== `${roomPath(slug)}/comments`) return failure('not_found')
  const site = c.req.header('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin') return failure('forbidden')
  const session = await authenticateBrowser(c.req.raw, c.env)
  if (session instanceof Response) return session
  const { member } = session
  if (c.env.config.authority.mode !== 'delegated' && member.status !== 'active') return failure('not_found')
  const runtime = sessionRuntime(c.env, session)
  const db = runtime.env.DB
  if (c.req.method === 'POST') {
    const action = await readAction(c.req.raw)
    if (action instanceof Response) return action
    return operate(runtime, session, slug, async (actor, id) =>
      Response.json(await write(db, actor, slug, action, id)),
    )
  }
  const input = listInput(url, slug)
  if (!input) return failure('invalid_input')
  return operate(runtime, session, slug, (actor, id) => list(db, actor, input, id))
})

async function operate(
  runtime: Runtime,
  session: BrowserSession,
  slug: string,
  run: (actor: Actor, expectedId: string) => Promise<Response>,
) {
  try {
    return await runDocumentOperation(
      runtime,
      'room.comments',
      { credential: { type: 'session', session }, member: session.member },
      slug,
      ({ actor }, id) => run(actor, id),
    )
  } catch (error) {
    if (error instanceof AuthorityUnavailable) {
      return Response.json({ error: 'unavailable' }, { status: 503, headers: { 'Retry-After': '5' } })
    }
    if (error instanceof ArtefactError || error instanceof CommentRateLimitError) return failure(error.code)
    throw error
  }
}
