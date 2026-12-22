import { describe, expect, it } from 'vitest'
import { type Actor, projectDelegatedActor } from '../src/core/actor-projection'
import { arrivalId } from '../src/core/artefact-head'
import { editFile, editNotes, publish, restoreRevision } from '../src/core/artefacts'
import { addComment } from '../src/core/comment-writes'
import { artefact, bound, confirmation, db } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  mcp,
  racing,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const slug = 'doc'
const id = crypto.randomUUID()
const page = { path: 'index.html', content: 'hello' }
const release = { slug, mode: 'replace' as const, files: [page] }
const tools: [string, object][] = [
  ['list_comments', { slug }],
  ['add_comment', { slug, body: 'Late' }],
  ['reply_comment', { slug, id, body: 'Late' }],
  ['edit_comment', { slug, id, body: 'Late' }],
  ['set_comment_status', { slug, id, status: 'resolved' }],
  ['delete_comment', { slug, id }],
  ['get_notes', { slug }],
  ['edit_notes', { slug, notes: { global: 'Speak' }, expectedRevision: 1 }],
  ['publish', release],
  ['publish', { ...release, expectedRevision: 1 }],
  ['publish', { ...release, audience: { groups: [{ group: 'team', access: 'reader' }] } }],
  ['edit_file', { slug, path: 'index.html', oldText: 'hello', newText: 'world', expectedRevision: 1 }],
  ['restore_revision', { slug, revision: 1 }],
]
const headers = { 'sec-fetch-site': 'same-origin' }
const room: [string, RequestInit][] = [
  [`/view/${slug}/comments`, { headers }],
  [
    `/view/${slug}/comments`,
    {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', origin: manage },
      body: JSON.stringify({ action: 'add', body: 'Late' }),
    },
  ],
  [`/view/${slug}/notes?revision=1`, { headers }],
]

const rename = (from: string, to: string) =>
  db.prepare('UPDATE artefacts SET slug = ?2 WHERE slug = ?1').bind(from, to)
const free = [rename(slug, 'away')]
const replace = [...free, rename('other', slug)]
const reset = [rename(slug, 'other'), rename('away', slug)]

function written() {
  return db
    .prepare(`SELECT (SELECT COUNT(*) FROM revisions) AS revisions, (SELECT COUNT(*) FROM comments) AS comments,
      (SELECT COUNT(*) FROM artefacts) AS documents,
      (SELECT COUNT(*) FROM members WHERE kind = 'delegated') AS refs,
      (SELECT COUNT(*) FROM audit_log WHERE action != 'authority.lookup') AS audits`)
    .first()
}

describe('a hidden document whose slug moves during the lookup', () => {
  // The caller sees neither document: whatever happens to the slug, each request answers the same.
  it.each([
    ['an internal caller without access', {}, false],
    ['an external caller', { affiliation: 'external' }, false],
    ['a caller whose credential ends meanwhile', {}, true],
  ])('answers %s as if it had stayed', async (_caller, facts, ends) => {
    await artefact({ slug, internal: 'none' })
    await artefact({ slug: 'other', internal: 'none' })
    const bearer = await token('user-outside')
    const session = await signedIn('outside', 'user-outside-room')
    application.answer = confirm(facts)
    const before = await written()
    const requests = [
      ...tools.map(([name, args]) => async () => [name, await toolResult(await mcp(bearer, name, args))]),
      ...room.map(([path, init]) => async () => {
        const response = await visit(session, path, init)
        return [path, response.status, await response.json()]
      }),
    ]
    for (const send of requests) {
      const answers = []
      for (const change of [[], free, replace]) {
        application.during = async () => {
          application.during = undefined
          if (change.length) await db.batch(change)
          if (!ends) return
          await db.prepare('UPDATE api_tokens SET revoked_at = 1').run()
          await db.prepare('UPDATE sessions SET revoked_at = 1').run()
        }
        answers.push(await send())
        await db.prepare('UPDATE api_tokens SET revoked_at = NULL').run()
        await db.prepare('UPDATE sessions SET revoked_at = NULL').run()
        if (change === replace) await db.batch(reset)
        else if (change === free) await rename('away', slug).run()
      }
      expect(answers).toEqual([answers[0], answers[0], answers[0]])
    }
    expect(await written()).toEqual(before)
    const outcomes = (await audits()).map(({ detail }) => detail.outcome)
    expect(outcomes).toHaveLength(requests.length * 3)
    expect(outcomes).not.toContain('allowed')
  })
})

describe('a visible document whose slug moves before the commit', () => {
  it('writes to neither document, retries included', async () => {
    const identity = bound('mover')
    const actor = await projectDelegatedActor(db, identity, confirmation(identity))
    if (!actor) throw new Error('Expected a projected actor')
    await publish(runtime, actor, { ...release, slug })
    await publish(runtime, actor, { ...release, slug: 'other' })
    const arrival = await arrivalId(db, slug)
    const before = await written()
    type Write = (on: typeof runtime, actor: Actor) => Promise<unknown>
    const notes = { slug, notes: { global: 'Speak' }, expectedRevision: 1 }
    const edit = { slug, path: 'index.html', oldText: 'hello', newText: 'world', expectedRevision: 1 }
    const writes: Write[] = [
      (on, actor) => publish(on, actor, release, undefined, arrival),
      (on, actor) => publish(on, actor, { ...release, expectedRevision: 1 }, undefined, arrival),
      (on, actor) => editFile(on, actor, edit, undefined, arrival),
      (on, actor) => editNotes(on, actor, notes, undefined, arrival),
      (on, actor) => restoreRevision(on, actor, slug, 1, undefined, arrival),
      (on, actor) => addComment(on.env.DB, actor, { slug, body: 'Late' }, arrival),
    ]
    for (const [index, write] of writes.entries()) {
      for (const change of [free, replace]) {
        const on = racing(() => db.batch(change))
        const code = await write(on, actor).then(
          () => 'written',
          (error) => error.code,
        )
        expect([index, code]).toEqual([index, expect.stringMatching(/^(conflict|not_found)$/)])
        expect([index, await written()]).toEqual([index, before])
        if (change === replace) await db.batch(reset)
        else await rename('away', slug).run()
      }
    }
  })
})
