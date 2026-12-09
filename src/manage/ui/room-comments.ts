import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import type { Member } from '../../core'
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
import { listComments } from '../../core/comments'
import { formBodyLimit, readBoundedBody } from '../../http'
import { roomPath } from '../../reading-room/paths'
import { requireBrowserSession } from '../login'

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
    fields[name] = name === 'slide' && /^[1-9][0-9]{0,4}$/.test(value) ? Number(value) : value
  }
  const parsed = listCommentsInput.safeParse(fields)
  return parsed.success ? parsed.data : null
}

async function list(db: D1Database, member: Member, slug: string, url: URL) {
  const artefact = await liveHead(db, member, slug, 'reader')
  const input = listInput(url, slug)
  if (!input) return failure('invalid_input')
  const page = await listComments(db, member.id, input)
  const paths = [...new Set(page.threads.flatMap(({ target }) => (target?.path ? [target.path] : [])))]
  // The room orphans a thread whose document the head no longer has: the guest only sees the shown one.
  const missing = paths.length
    ? await db
        .prepare(`SELECT value AS path FROM json_each(?3)
          WHERE value NOT IN (SELECT path FROM files WHERE artefact_id = ?1 AND revision = ?2)`)
        .bind(artefact.id, artefact.revision, JSON.stringify(paths))
        .all<{ path: string }>()
    : { results: [] }
  return Response.json({
    ...page,
    viewer: { id: member.id, affiliation: member.affiliation, access: levels[artefact.rank - 1] },
    missingPaths: missing.results.map(({ path }) => path),
  })
}

async function write(db: D1Database, memberId: string, slug: string, request: Request) {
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
  const input = parsed.data
  switch (input.action) {
    case 'add':
      return Response.json(
        await addComment(db, memberId, { slug, body: input.body, target: input.target, scope: input.scope }),
      )
    case 'reply':
      return Response.json(await replyComment(db, memberId, { slug, id: input.id, body: input.body }))
    case 'edit':
      return Response.json(await editComment(db, memberId, { slug, id: input.id, body: input.body }))
    case 'status':
      return Response.json(await setCommentStatus(db, memberId, { slug, id: input.id, status: input.status }))
    case 'delete':
      return Response.json(await deleteComment(db, memberId, { slug, id: input.id }))
  }
}

roomComments.on(['GET', 'POST'], '/view/:slug/comments', async (c) => {
  const url = new URL(c.req.url)
  const slug = c.req.param('slug')
  if (!artefactSlug.test(slug) || url.pathname !== `${roomPath(slug)}/comments`) return failure('not_found')
  const site = c.req.header('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin') return failure('forbidden')
  const session = await requireBrowserSession(c.req.raw, c.env)
  if (session instanceof Response) return session
  const { member } = session
  if (member.status !== 'active') return failure('not_found')
  const db = c.env.env.DB
  try {
    return c.req.method === 'GET'
      ? await list(db, member, slug, url)
      : await write(db, member.id, slug, c.req.raw)
  } catch (error) {
    if (error instanceof ArtefactError || error instanceof CommentRateLimitError) return failure(error.code)
    throw error
  }
})
