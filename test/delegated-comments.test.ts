import { expect, it } from 'vitest'
import { projectDelegatedActor } from '../src/core/actor-projection'
import { addComment } from '../src/core/comment-writes'
import { roomComments } from '../src/manage/ui/room-comments'
import { artefact, bound, confirmation, db, grantReference } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
} from './delegated-operation-harness'
import { manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

async function stored() {
  const row = await db
    .prepare(`SELECT
      (SELECT count(*) FROM comments) AS comments,
      (SELECT count(*) FROM members WHERE kind = 'delegated') AS refs,
      (SELECT count(*) FROM audit_log WHERE action LIKE 'comment.%') AS writes`)
    .first<{ comments: number; refs: number; writes: number }>()
  if (!row) throw new Error('Expected comment counts')
  return row
}

function room(session: { cookie: string }, slug: string) {
  const send = (init: RequestInit = {}) =>
    roomComments.request(
      new Request(new URL(`/view/${slug}/comments`, manage), {
        ...init,
        headers: { 'Sec-Fetch-Site': 'same-origin', ...session, ...init.headers },
      }),
      undefined,
      runtime,
    )
  return {
    get: () => send(),
    post: (body: object) =>
      send({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }
}

it('lets confirmed facts list, add, reply, edit, resolve and delete', async () => {
  const bearer = await token('user-comments')
  const id = await artefact({ slug: 'granted', internal: 'none' })
  await grantReference(id, 'grp-1', 'editor')
  application.answer = confirm({ groups: ['grp-1'] })

  const added = await toolResult(await mcp(bearer, 'add_comment', { slug: 'granted', body: 'Note' }))
  expect(added.isError).toBe(false)
  expect(added.value).toMatchObject({
    scope: 'internal',
    body: 'Note',
    author: { kind: 'delegated', name: 'user-comments' },
  })
  const author = added.value.author.id
  const reply = await toolResult(
    await mcp(bearer, 'reply_comment', { slug: 'granted', id: added.value.id, body: 'Reply' }),
  )
  expect(reply.value).toMatchObject({ parentId: added.value.id, scope: 'internal', author: { id: author } })
  expect(
    (
      await toolResult(
        await mcp(bearer, 'edit_comment', { slug: 'granted', id: added.value.id, body: ' Edited ' }),
      )
    ).value.body,
  ).toBe('Edited')
  expect(
    await toolResult(
      await mcp(bearer, 'set_comment_status', { slug: 'granted', id: added.value.id, status: 'resolved' }),
    ),
  ).toMatchObject({ isError: false, value: { status: 'resolved', resolvedBy: { id: author } } })
  const listed = await toolResult(await mcp(bearer, 'list_comments', { slug: 'granted', status: 'resolved' }))
  expect(listed.value.threads).toEqual([
    expect.objectContaining({
      id: added.value.id,
      replies: [expect.objectContaining({ id: reply.value.id })],
    }),
  ])
  expect(
    await toolResult(await mcp(bearer, 'delete_comment', { slug: 'granted', id: reply.value.id })),
  ).toMatchObject({ isError: false, value: {} })

  expect(lookups()).toHaveLength(6)
  expect((await audits()).map(({ detail }) => [detail.operation, detail.outcome])).toEqual([
    ['mcp.add_comment', 'allowed'],
    ['mcp.reply_comment', 'allowed'],
    ['mcp.edit_comment', 'allowed'],
    ['mcp.set_comment_status', 'allowed'],
    ['mcp.list_comments', 'allowed'],
    ['mcp.delete_comment', 'allowed'],
  ])
})

it('hides an artefact without access and refuses an external internal post without writing', async () => {
  const bearer = await token('user-deny')
  await artefact({ slug: 'closed', internal: 'none' })
  expect(await toolResult(await mcp(bearer, 'list_comments', { slug: 'closed' }))).toMatchObject({
    isError: true,
    value: { error: 'not_found' },
  })

  await artefact({ slug: 'shared-only', visibility: 'public' })
  application.answer = confirm({ affiliation: 'external' })
  expect(
    await toolResult(
      await mcp(bearer, 'add_comment', { slug: 'shared-only', body: 'no', scope: 'internal' }),
    ),
  ).toMatchObject({ isError: true, value: { error: 'forbidden' } })
  expect(await stored()).toEqual({ comments: 0, refs: 0, writes: 0 })
  expect((await audits()).map(({ detail }) => detail.outcome)).toEqual(['denied', 'denied'])
  expect(lookups()).toHaveLength(2)
})

it('writes nothing when authority is unavailable', async () => {
  const bearer = await token('user-down')
  await artefact({ slug: 'down', internal: 'reader' })
  application.answer = () => 'fail'
  expect(await toolResult(await mcp(bearer, 'add_comment', { slug: 'down', body: 'no' }))).toMatchObject({
    isError: true,
    value: { error: 'unavailable', retryable: true },
  })
  expect(await stored()).toEqual({ comments: 0, refs: 0, writes: 0 })
  expect((await audits())[0].detail.outcome).toBe('unavailable')
  expect(lookups()).toHaveLength(1)
})

it('checks a room session again and reads a public artefact at rank 1', async () => {
  const session = await signedIn('alice', 'user-room')
  await artefact({ slug: 'private-room', internal: 'reader' })
  const panel = room(session, 'private-room')
  const first = await panel.post({ action: 'add', body: 'Team' })
  expect(first.status).toBe(200)
  const created = await first.json<{ author: { id: string } }>()
  expect(created).toMatchObject({ scope: 'internal', author: { kind: 'delegated', name: 'user-room' } })
  expect(created.author.id).not.toBe('alice')

  application.answer = confirm({ affiliation: 'external' })
  const second = await panel.get()
  expect(second.status).toBe(404)
  expect(await second.json()).toEqual({ error: 'not_found' })
  expect(lookups()).toHaveLength(2)
  expect(new Set(lookups().map(({ body }) => body.operation_id)).size).toBe(2)
  expect((await audits()).map(({ detail }) => [detail.operation, detail.outcome])).toEqual([
    ['room.comments', 'allowed'],
    ['room.comments', 'denied'],
  ])

  await artefact({ slug: 'public-room', visibility: 'public', internal: 'none' })
  application.answer = confirm()
  const open = await room(session, 'public-room').get()
  expect(open.status).toBe(200)
  expect(await open.json()).toMatchObject({
    threads: [],
    viewer: { affiliation: 'internal', access: 'reader' },
  })
  expect(lookups()).toHaveLength(3)
})

it('keeps the room on its document when the slug changes hands during the lookup', async () => {
  const session = await signedIn('eve', 'user-room-moved')
  await artefact({ slug: 'shown', internal: 'reader' })
  await artefact({ slug: 'successor', internal: 'reader' })
  expect((await room(session, 'successor').post({ action: 'add', body: 'Elsewhere' })).status).toBe(200)
  const before = await stored()
  const swap = async () => {
    application.during = undefined
    await db.batch([
      db.prepare("UPDATE artefacts SET slug = 'swap' WHERE slug = 'shown'"),
      db.prepare("UPDATE artefacts SET slug = 'shown' WHERE slug = 'successor'"),
      db.prepare("UPDATE artefacts SET slug = 'successor' WHERE slug = 'swap'"),
    ])
  }
  for (const send of [
    () => room(session, 'shown').get(),
    () => room(session, 'shown').post({ action: 'add', body: 'Late' }),
  ]) {
    application.during = swap
    const response = await send()
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  }
  expect(await stored()).toEqual(before)
  expect((await room(session, 'shown').get()).status).toBe(200)
})

it('rejects a malformed room body before any lookup', async () => {
  const session = await signedIn('cara', 'user-malformed')
  await artefact({ slug: 'malformed', internal: 'reader' })
  const response = await room(session, 'malformed').post({ action: 'nope' })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'invalid_input' })
  expect(lookups()).toEqual([])
  expect(await audits()).toEqual([])
})

it('returns retryable 503 from the room and leaves no comment', async () => {
  const session = await signedIn('bob', 'user-room-down')
  await artefact({ slug: 'room-down', internal: 'reader' })
  application.answer = () => 'fail'
  const response = await room(session, 'room-down').post({ action: 'add', body: 'no' })
  expect(response.status).toBe(503)
  expect(response.headers.get('Retry-After')).toBe('5')
  expect(await response.json()).toEqual({ error: 'unavailable' })
  expect(await stored()).toEqual({ comments: 0, refs: 0, writes: 0 })
  expect((await audits())[0].detail).toMatchObject({ operation: 'room.comments', outcome: 'unavailable' })
})

it('rolls a direct delegated refusal back and keeps a later allowed write', async () => {
  await artefact({ slug: 'direct', visibility: 'public' })
  const identity = bound('direct-user')
  const external = await projectDelegatedActor(
    db,
    identity,
    confirmation(identity, { affiliation: 'external' }),
  )
  if (!external) throw new Error('Expected a projected actor')
  await expect(
    addComment(db, external, { slug: 'direct', body: 'no', scope: 'internal' }),
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(await stored()).toEqual({ comments: 0, refs: 0, writes: 0 })

  const internal = await projectDelegatedActor(db, identity, confirmation(identity))
  if (!internal) throw new Error('Expected a projected actor')
  expect(await addComment(db, internal, { slug: 'direct', body: 'yes' })).toMatchObject({
    scope: 'internal',
    author: { id: internal.id, kind: 'delegated' },
  })
  expect(await stored()).toEqual({ comments: 1, refs: 1, writes: 1 })
})
