import { expect, it } from 'vitest'
import { attributionReference } from '../src/core/attribution'
import { db } from './actor-projection-helpers'
import { type Directory, delegatedDirectory } from './delegated-directory'
import { delegatedDocument } from './delegated-documents'
import { instance } from './delegated-examples-harness'
import { audits, setupDelegatedOperations, signedIn, visit } from './delegated-operation-harness'
import { documentPage, setupStorage } from './http'

// The names the Details panel shows under a delegated authority, asked for when it opens.
setupStorage()
setupDelegatedOperations()

const context = 'ctx-unit-a'

// The owner wrote the first and third versions, and someone else the second.
async function installed(
  extra: Partial<Directory> = {},
  second: { kind: 'human' | 'service'; subject: string } = { kind: 'human', subject: 'author' },
) {
  const { target, sent } = delegatedDirectory({
    people: {
      owner: { label: 'Owner Nine', contexts: [context] },
      author: { label: 'Author <Ten>', contexts: [context], status: 'inactive' },
    },
    ...extra,
  })
  const id = await delegatedDocument({ slug: 'plan', context, owner: 'owner' })
  const owner = await attributionReference(db, instance, { kind: 'human', subject: 'owner' })
  const author = await attributionReference(db, instance, second)
  await author.ensure.run()
  for (const [number, by] of [
    [2, author.memberId],
    [3, owner.memberId],
  ] as const)
    await db.batch([
      db
        .prepare('INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES (?, ?, ?, 1)')
        .bind(id, number, by),
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          VALUES (?, ?, 'index.html', ?, 1, 'text/html')`)
        .bind(id, number, '0'.repeat(64)),
      db.prepare('UPDATE artefacts SET current_revision = ? WHERE id = ?').bind(number, id),
    ])
  const session = await signedIn('local-owner', 'owner')
  const members = () => db.prepare('SELECT * FROM members ORDER BY id').all()
  const before = (await members()).results
  const visited = () => visit(session, documentPage('plan'), {}, target)
  const open = async () => {
    const response = await visited()
    const html = await response.text()
    expect(response.status).toBe(200)
    // Reading a name stores nothing: neither on the person nor in the audit.
    expect((await members()).results).toEqual(before)
    expect(JSON.stringify(await audits())).not.toMatch(/Owner Nine|Author/)
    return html.slice(html.indexOf('id="forge-room-panel-details"')).split('</aside>')[0] ?? ''
  }
  return { open, visited, asked: () => sent.filter(({ path }) => path.endsWith('/subjects')) }
}

it('names the owner and each author in one request, whatever the number of versions', async () => {
  const { open, asked } = await installed()
  const details = await open()
  // The owner, the current version and the first one.
  expect(details.match(/>Owner Nine</g)).toHaveLength(3)
  expect(details.match(/>Author &lt;Ten&gt;</g)).toHaveLength(1)
  expect(details).not.toContain('Name not available')
  const [request, ...others] = asked()
  expect(others).toEqual([])
  expect(new Set(request?.body.describe as unknown[])).toEqual(
    new Set([
      { kind: 'human', subject: 'owner', context },
      { kind: 'human', subject: 'author', context },
    ]),
  )
})

it.each<[string, Partial<Directory>]>([
  ['knows nobody by that reference', { people: { owner: { label: '', contexts: [context] } } }],
  ['does not answer', { distort: () => ({ status: 503, body: {} }) }],
])('says a name is missing when the application %s, and still opens', async (_, extra) => {
  const { open, asked } = await installed(extra)
  const details = await open()
  expect(details).toContain('Name not available (<code>author</code>)')
  expect(asked()).toHaveLength(1)
})

it('refuses the page when the application refuses the identity it named', async () => {
  const { visited } = await installed({
    distort: ({ body }) => ({
      status: 403,
      body: { ...body, subjects: undefined, error: { class: 'identity_mismatch' } },
    }),
  })
  const response = await visited()
  expect(response.status).toBe(404)
  expect(await response.text()).not.toContain('forge-room__panel')
  expect((await audits()).at(-1)?.detail).toMatchObject({
    operation: 'manage.room',
    confirmation: 'confirmed',
    outcome: 'denied',
  })
})

it('asks nothing about an author who is not a person', async () => {
  const { open, asked } = await installed({}, { kind: 'service', subject: 'robot' })
  expect(await open()).toContain('Name not available (<code>robot</code>)')
  expect(asked().map(({ body }) => body.describe)).toEqual([[{ kind: 'human', subject: 'owner', context }]])
})
