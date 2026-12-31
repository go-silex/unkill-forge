import { describe, expect, it } from 'vitest'
import type { Actor } from '../src/core/actor-projection'
import { arrivalId } from '../src/core/artefact-head'
import { editFile, editNotes, publish, restoreRevision } from '../src/core/artefacts'
import { addComment } from '../src/core/comment-writes'
import { artefact, db, delegated } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  holding,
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
const tools: [name: string, args: object, variant?: string][] = [
  ['list_comments', { slug }],
  ['add_comment', { slug, body: 'Late' }],
  ['reply_comment', { slug, id, body: 'Late' }],
  ['edit_comment', { slug, id, body: 'Late' }],
  ['set_comment_status', { slug, id, status: 'resolved' }],
  ['delete_comment', { slug, id }],
  ['get_notes', { slug }],
  ['edit_notes', { slug, notes: { global: 'Speak' }, expectedRevision: 1 }],
  ['publish', release, 'without an expected revision'],
  ['publish', { ...release, expectedRevision: 1 }, 'with an expected revision'],
  [
    'publish',
    { ...release, audience: { groups: [{ reference: 'team', access: 'reader' }] } },
    'with an audience',
  ],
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

type Send = (bearer: string, session: { cookie: string }) => Promise<unknown>
const journeys: [string, Send][] = [
  ...tools.map(([name, args, variant]): [string, Send] => [
    variant ? `${name} ${variant}` : name,
    async (bearer) => toolResult(await mcp(bearer, name, args)),
  ]),
  ...room.map(([path, init]): [string, Send] => [
    `${init.method ?? 'GET'} ${path}`,
    async (_bearer, session) => {
      const response = await visit(session, path, init)
      return [response.status, await response.json()]
    },
  ]),
]

describe.each([
  ['an internal caller without access', {}, false],
  ['an external caller', { affiliation: 'external' }, false],
  ['a caller whose credential ends meanwhile', {}, true],
])('a hidden document whose slug moves during the lookup, for %s', (_caller, facts, ends) => {
  // The caller sees neither document: whatever happens to the slug, the request answers the same.
  it.each(journeys)('answers %s as if it had stayed', async (journey, send) => {
    await artefact({ slug })
    await artefact({ slug: 'other' })
    const bearer = await token('user-outside')
    const session = await signedIn('outside', 'user-outside-room')
    application.answer = confirm(facts)
    const before = await written()
    const answers = []
    for (const change of [[], free, replace]) {
      application.during = async () => {
        application.during = undefined
        if (change.length) await db.batch(change)
        if (!ends) return
        await db.prepare('UPDATE api_tokens SET revoked_at = 1').run()
        await db.prepare('UPDATE sessions SET revoked_at = 1').run()
      }
      answers.push(await send(bearer, session))
      await db.prepare('UPDATE api_tokens SET revoked_at = NULL').run()
      await db.prepare('UPDATE sessions SET revoked_at = NULL').run()
      if (change === replace) await db.batch(reset)
      else if (change === free) await rename('away', slug).run()
    }
    // One difference: a caller who may create nowhere is told so, but a publication that could create hears
    // that the slug is unavailable when the document it named leaves it during the lookup.
    const [stayed, , replaced] = answers
    const creatorless = 'affiliation' in facts && /^publish with(out| an audience)/.test(journey)
    if (creatorless) expect(stayed).toMatchObject({ value: { reason: 'no_creation_context' } })
    expect(answers).toEqual([
      stayed,
      creatorless
        ? { isError: true, value: { error: 'conflict', message: 'The slug is unavailable' } }
        : stayed,
      replaced,
    ])
    expect(replaced).toEqual(stayed)
    expect(await written()).toEqual(before)
    const outcomes = (await audits()).map(({ detail }) => detail.outcome)
    expect(outcomes).toHaveLength(answers.length)
    expect(outcomes).not.toContain('allowed')
  })
})

describe('a reading-room comment whose body is still arriving', () => {
  // The body is first read, and `change` runs, once the handler waits for it.
  function posting(session: { cookie: string }, body: string, change: () => Promise<unknown>, on = runtime) {
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await change()
          controller.enqueue(new TextEncoder().encode(body))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    const init = { ...room[1][1], body: stream }
    return visit(session, `/view/${slug}/comments`, init, on)
  }
  const settle = (change: D1PreparedStatement[]) => async () => {
    if (change.length) await db.batch(change)
  }
  const restore = (change: D1PreparedStatement[]) =>
    settle(change === replace ? reset : change === free ? [rename('away', slug)] : [])()
  const comments = async () => (await db.prepare('SELECT * FROM comments ORDER BY id').all()).results

  it('writes to no successor, for any action', async () => {
    const session = await signedIn('writer', 'user-writer')
    application.answer = confirm(holding('manager'))
    await artefact({ slug: 'other' })
    // The caller's own comment on the successor: each action would succeed there.
    await rename('other', slug).run()
    const added = await posting(session, JSON.stringify({ action: 'add', body: 'Mine' }), settle([]))
    const { id } = await added.json<{ id: string }>()
    await rename(slug, 'other').run()
    await artefact({ slug })
    const [before, rows] = [await written(), await comments()]
    for (const action of [
      { action: 'add', body: 'Late' },
      { action: 'reply', id, body: 'Late' },
      { action: 'edit', id, body: 'Late' },
      { action: 'status', id, status: 'resolved' },
      { action: 'delete', id },
    ]) {
      for (const change of [free, replace]) {
        const response = await posting(session, JSON.stringify(action), settle(change))
        expect([action.action, response.status]).toEqual([action.action, 404])
        expect(await response.json()).toEqual({ error: 'not_found' })
        await restore(change)
      }
    }
    expect([await written(), await comments()]).toEqual([before, rows])
  })

  it('refuses alike for a hidden document and an ended session, wherever the slug goes', async () => {
    const session = await signedIn('outside', 'user-outside')
    await artefact({ slug })
    await artefact({ slug: 'other' })
    const before = await written()
    for (const [ends, status] of [
      [false, 404],
      [true, 403],
    ] as const) {
      for (const change of [[], free, replace]) {
        const response = await posting(session, JSON.stringify({ action: 'add', body: 'Late' }), async () => {
          await settle(change)()
          if (ends) await db.prepare('UPDATE sessions SET revoked_at = 1').run()
        })
        expect([ends, response.status]).toEqual([ends, status])
        await db.prepare('UPDATE sessions SET revoked_at = NULL').run()
        await restore(change)
      }
    }
    expect(await written()).toEqual(before)
  })

  it('reads the document ID once and makes no lookup for an invalid body', async () => {
    const session = await signedIn('reader', 'user-reader')
    application.answer = confirm(holding('reader'))
    await artefact({ slug })
    const arrivals: string[] = []
    const DB = new Proxy(db, {
      get(inner, property) {
        if (property === 'prepare')
          return (sql: string) => {
            if (sql === 'SELECT id FROM artefacts WHERE slug = ?') arrivals.push(sql)
            return inner.prepare(sql)
          }
        const value = Reflect.get(inner, property)
        return typeof value === 'function' ? value.bind(inner) : value
      },
    })
    const on = { ...runtime, env: { ...runtime.env, DB } }
    expect((await posting(session, '{"action":"nope"}', settle([]), on)).status).toBe(400)
    expect([arrivals.length, application.calls.length, await audits()]).toEqual([1, 0, []])
    const added = await posting(session, JSON.stringify({ action: 'add', body: 'Hi' }), settle([]), on)
    expect([added.status, arrivals.length, application.calls.length]).toEqual([200, 2, 1])
  })
})

describe('a visible document whose slug moves before the commit', () => {
  it('writes to neither document, retries included', async () => {
    const bearer = await token('mover')
    for (const name of [slug, 'other'])
      expect((await toolResult(await mcp(bearer, 'publish', { slug: name, files: [page] }))).isError).toBe(
        false,
      )
    // The same person, who owns both documents.
    const actor = await delegated('mover')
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
