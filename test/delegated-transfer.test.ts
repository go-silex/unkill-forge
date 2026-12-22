import { describe, expect, it } from 'vitest'
import { artefact, db, delegated, grantReference, localMember } from './actor-projection-helpers'
import {
  type Answer,
  application,
  audits,
  type Call,
  confirm,
  lookups,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const recipientQueries = () =>
  application.calls.filter(({ path }) => path === '/forge-authority/v1/recipients')
const outcomes = async () => (await audits()).map(({ detail }) => [detail.operation, detail.outcome])

// A synthetic application: the people an actor may discover, all eligible unless named otherwise. An
// unknown, inactive, external, hidden or service subject gets the same verdict.
function people(overrides: object, found: string[], eligible = found) {
  return (call: Call): Answer => {
    if (!call.path.endsWith('/recipients')) return confirm(overrides)(call)
    const { body } = call
    if (body.search)
      return {
        status: 200,
        body: {
          ...body,
          recipients: found.map((subject) => ({ subject, label: `Person ${subject}` })),
          next_cursor: null,
        },
      }
    const subject = String(body.confirm)
    return { status: 200, body: { ...body, recipient: { subject, eligible: eligible.includes(subject) } } }
  }
}

const ownerOf = (id: string) =>
  db.prepare('SELECT owner_id FROM artefacts WHERE id = ?').bind(id).first<string>('owner_id')
const referenceOf = (subject: string) =>
  db
    .prepare("SELECT id FROM members WHERE kind = 'delegated' AND delegated_subject = ?")
    .bind(subject)
    .first<string>('id')
const transfers = async (id: string) =>
  (
    await db
      .prepare(
        "SELECT member_id, detail_json FROM audit_log WHERE action = 'artefact.transfer' AND artefact_id = ?",
      )
      .bind(id)
      .all<{ member_id: string; detail_json: string }>()
  ).results.map((row) => ({ by: row.member_id, ...JSON.parse(row.detail_json) }))

function post(session: { cookie: string }, slug: string, { recipient, ...fields }: Record<string, string>) {
  // The form carries the opaque subject as JSON.
  const body = new URLSearchParams(fields)
  if (recipient !== undefined) body.set('recipient', JSON.stringify(recipient))
  return visit(session, `/artefacts/${slug}/owner`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
    body: body.toString(),
  })
}

// A live document with one revision, so its detail page can be shown.
async function document(slug: string, owner: string) {
  const id = await artefact({ slug, owner })
  await db
    .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
      VALUES (?, 1, 'founder', 1, 'Seed', 'index.html')`)
    .bind(id)
    .run()
  return id
}

// A document owned by the delegated person `user-owner`, signed in.
async function owned(slug: string) {
  const owner = await delegated('user-owner')
  const id = await document(slug, owner.id)
  const session = await signedIn('local-owner', 'user-owner')
  const transfer = {
    action: 'transfer',
    artefactId: id,
    expectedOwnerId: owner.id,
    recipient: 'user-next',
  }
  return { id, owner, session, transfer }
}

const admin = { administration: { global: true, scopes: [] } }

describe('delegated ownership transfer', () => {
  it('searches discoverable people for the owner, then confirms the chosen one again', async () => {
    const { id, owner, session, transfer } = await owned('handover')
    application.answer = people({}, ['user-next', 'user-owner'])

    const detail = await visit(session, '/artefacts/handover')
    expect(await detail.text()).toContain('href="/artefacts/handover/owner"')
    expect(recipientQueries()).toEqual([])

    const page = await (await visit(session, '/artefacts/handover/owner?query=per')).text()
    expect(recipientQueries().map(({ body }) => body.search)).toEqual([{ text: 'per', limit: 20 }])
    expect(page).toContain('Person user-next')
    // The current owner is no choice, and only an administrator can take ownership.
    expect(page).not.toContain('Person user-owner')
    expect(page).not.toContain('value="recover"')
    // A search stores no one.
    expect(await referenceOf('user-next')).toBeNull()

    const response = await post(session, 'handover', transfer)
    expect(response.status).toBe(303)
    // The previous owner keeps only what the audience gives: here, nothing.
    expect(response.headers.get('location')).toMatch(/^\/artefacts\?flash-id=/)
    const next = await referenceOf('user-next')
    expect(await ownerOf(id)).toBe(next)
    expect(await transfers(id)).toEqual([{ by: owner.id, from: owner.id, to: next }])
    expect(lookups()).toHaveLength(3)
    expect(recipientQueries().at(-1)?.body).toMatchObject({
      operation_id: lookups()[2].body.operation_id,
      confirm: 'user-next',
    })
    expect(await outcomes()).toContainEqual(['manage.transfer', 'allowed'])
  })

  it.each([
    ['ineligible', people({}, ['user-next'], []), 303],
    ['unavailable', (call: Call) => (call.path.endsWith('/recipients') ? 'fail' : confirm()(call)), 503],
    [
      'about someone else',
      (call: Call) =>
        call.path.endsWith('/recipients')
          ? { status: 200, body: { ...call.body, recipient: { subject: 'user-other', eligible: true } } }
          : confirm()(call),
      503,
    ],
    [
      'of another operation',
      (call: Call) =>
        call.path.endsWith('/recipients')
          ? {
              status: 200,
              body: {
                ...call.body,
                operation_id: 'x'.repeat(43),
                recipient: { subject: 'user-next', eligible: true },
              },
            }
          : confirm()(call),
      503,
    ],
  ] as [string, (call: Call) => Answer, number][])(
    'keeps the owner when the confirmation of the recipient is %s',
    async (_name, answer, status) => {
      const { id, owner, session, transfer } = await owned('kept')
      application.answer = answer
      const response = await post(session, 'kept', transfer)
      expect(response.status).toBe(status)
      expect(response.headers.get('retry-after')).toBe(status === 503 ? '5' : null)
      expect(await ownerOf(id)).toBe(owner.id)
      expect(await referenceOf('user-next')).toBeNull()
      expect(await transfers(id)).toEqual([])
    },
  )

  it.each([
    ['has become external', { affiliation: 'external' }, 404],
    ['has become inactive', { status: 'inactive' }, 404],
  ])('refuses an owner who %s, before asking about anyone else', async (_name, overrides, status) => {
    const { id, owner, session, transfer } = await owned('lost')
    application.answer = people(overrides, ['user-next'])
    expect((await visit(session, '/artefacts/lost/owner')).status).toBe(status)
    expect((await post(session, 'lost', transfer)).status).toBe(status)
    expect(recipientQueries()).toEqual([])
    expect(await ownerOf(id)).toBe(owner.id)
  })

  it('keeps an active internal owner’s access and transfer after losing every group', async () => {
    const { id, session, transfer } = await owned('groupless')
    await grantReference(id, 'grp-7', 'manager')
    application.answer = people({ groups: [] }, ['user-next'])
    expect((await visit(session, '/artefacts/groupless')).status).toBe(200)
    expect((await post(session, 'groupless', transfer)).status).toBe(303)
    expect(await ownerOf(id)).toBe(await referenceOf('user-next'))
  })

  it.each([
    ['a Manager', { groups: ['grp-7'] }, 200],
    ['a group administrator', { administration: { global: false, scopes: ['grp-7'] } }, 404],
  ])('refuses %s who does not own the document', async (_name, overrides, status) => {
    const { id, owner, transfer } = await owned('managed')
    await grantReference(id, 'grp-7', 'manager')
    const session = await signedIn('someone', 'user-someone')
    // The local administrator role is stale and decides nothing.
    await db
      .prepare(
        "UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal' WHERE id = 'someone'",
      )
      .run()
    application.answer = people(overrides, ['user-next'])
    expect((await visit(session, '/artefacts/managed/owner')).status).toBe(404)
    expect((await post(session, 'managed', transfer)).status).toBe(404)
    expect((await post(session, 'managed', { ...transfer, action: 'recover', recipient: '' })).status).toBe(
      400,
    )
    const recover = { action: 'recover', artefactId: id, expectedOwnerId: owner.id }
    expect((await post(session, 'managed', recover)).status).toBe(404)
    expect(recipientQueries()).toEqual([])
    expect(await ownerOf(id)).toBe(owner.id)
    const detail = await visit(session, '/artefacts/managed')
    expect(detail.status).toBe(status)
    expect(await detail.text()).not.toContain('/artefacts/managed/owner')
  })

  it('lets a global administrator take a document over explicitly, without a recipient query', async () => {
    const owner = await delegated('user-gone')
    const id = await document('orphan', owner.id)
    const session = await signedIn('chief', 'user-chief')
    application.answer = people(admin, ['user-next'])

    const detail = await visit(session, '/artefacts/orphan')
    expect(detail.status).toBe(200)
    // Forge cannot know whether the owner is active, and does not infer it from a local row.
    expect(await detail.text()).not.toContain('Inactive')
    expect(await (await visit(session, '/artefacts/orphan/owner')).text()).toContain('value="recover"')
    // Reading either page transfers nothing.
    expect(await ownerOf(id)).toBe(owner.id)

    application.calls = []
    const recover = { action: 'recover', artefactId: id, expectedOwnerId: owner.id }
    expect((await post(session, 'orphan', recover)).status).toBe(303)
    expect(application.calls.map(({ path }) => path)).toEqual(['/forge-authority/v1/actor'])
    const chief = await referenceOf('user-chief')
    expect(await ownerOf(id)).toBe(chief)
    expect(await transfers(id)).toEqual([{ by: chief, from: owner.id, to: chief }])
  })

  it('recovers nothing from a saved form once the administrator lost that right or it is unconfirmed', async () => {
    const owner = await delegated('user-gone')
    const id = await artefact({ slug: 'guarded', owner: owner.id })
    const session = await signedIn('chief', 'user-chief')
    application.answer = people(admin, [])
    expect((await visit(session, '/artefacts/guarded/owner')).status).toBe(200)
    const recover = { action: 'recover', artefactId: id, expectedOwnerId: owner.id }

    application.answer = people({}, [])
    expect((await post(session, 'guarded', recover)).status).toBe(404)
    application.answer = people({ ...admin, affiliation: 'external' }, [])
    expect((await post(session, 'guarded', recover)).status).toBeGreaterThanOrEqual(400)
    application.answer = () => 'fail'
    expect((await post(session, 'guarded', recover)).status).toBe(503)
    expect(await ownerOf(id)).toBe(owner.id)
    expect(await transfers(id)).toEqual([])
  })

  it('transfers a document that a local member still owns from before', async () => {
    await localMember('legacy')
    const id = await artefact({ slug: 'legacy-doc', owner: 'legacy' })
    const session = await signedIn('chief', 'user-chief')
    application.answer = people(admin, ['user-next'])
    const transfer = {
      action: 'transfer',
      artefactId: id,
      expectedOwnerId: 'legacy',
      recipient: 'user-next',
    }
    expect((await post(session, 'legacy-doc', transfer)).status).toBe(303)
    expect(await ownerOf(id)).toBe(await referenceOf('user-next'))
  })

  it('transfers to the person selected, whatever line breaks a browser rewrites in the form', async () => {
    const { id, session, transfer } = await owned('exact')
    application.answer = people({}, ['person\n1', 'person\r\n1'])
    const page = await (await visit(session, '/artefacts/exact/owner')).text()
    const [first] = [...page.matchAll(/name="recipient" value="([^"]*)"/g)]
    const submitted = first[1].replaceAll('&quot;', '"').replace(/\r?\n/g, '\r\n')
    const { recipient: _, ...fields } = transfer
    const response = await visit(session, '/artefacts/exact/owner', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams({ ...fields, recipient: submitted }).toString(),
    })
    expect(response.status).toBe(303)
    expect(await ownerOf(id)).toBe(await referenceOf('person\n1'))
    expect(await referenceOf('person\r\n1')).toBeNull()
  })

  it('commits nothing when the owner, document or session changes concurrently', async () => {
    const { id, owner, session, transfer } = await owned('raced')
    const rival = await delegated('user-rival')
    application.answer = people({}, ['user-next'])
    const to = (value: string) =>
      db.prepare('UPDATE artefacts SET owner_id = ? WHERE id = ?').bind(value, id).run()

    // Between the check and the write, for the owner and for an administrator who keeps the right.
    const during = () => {
      application.during = async ({ path }) => path.endsWith('/recipients') && to(rival.id)
    }
    during()
    expect((await post(session, 'raced', transfer)).status).toBe(404)
    expect(await ownerOf(id)).toBe(rival.id)
    await to(owner.id)
    application.answer = people(admin, ['user-next'])
    during()
    const conflicting = await post(session, 'raced', transfer)
    application.during = undefined
    expect(conflicting.headers.get('location')).toContain('/artefacts/raced/owner?flash-id=')
    expect(recipientQueries()).toHaveLength(2)
    expect(await ownerOf(id)).toBe(rival.id)
    expect(await referenceOf('user-next')).toBeNull()
    expect(await transfers(id)).toEqual([])
    // Before the check, from a form that shows the previous owner.
    application.answer = people(admin, ['user-next'])
    const stale = await post(session, 'raced', transfer)
    expect(stale.status).toBe(303)
    expect(stale.headers.get('location')).toContain('/artefacts/raced/owner?flash-id=')
    expect(await ownerOf(id)).toBe(rival.id)

    // Another document took the slug.
    await to(owner.id)
    expect((await post(session, 'raced', { ...transfer, artefactId: crypto.randomUUID() })).status).not.toBe(
      200,
    )
    expect(await ownerOf(id)).toBe(owner.id)

    // The session ends while the recipient is being confirmed.
    application.during = async ({ path }) =>
      path.endsWith('/recipients') &&
      db.prepare("UPDATE sessions SET revoked_at = 1 WHERE member_id = 'local-owner'").run()
    expect((await post(session, 'raced', transfer)).status).toBeGreaterThanOrEqual(400)
    expect(await ownerOf(id)).toBe(owner.id)
    expect(await referenceOf('user-next')).toBeNull()
    expect(await transfers(id)).toEqual([])
  })

  it('refuses the current owner and standalone forms, and writes nothing', async () => {
    const { id, owner, session, transfer } = await owned('same')
    application.answer = people({}, ['user-owner', 'user-next'])
    expect((await post(session, 'same', { ...transfer, recipient: 'user-owner' })).status).toBe(303)
    expect(recipientQueries()).toEqual([])
    const saved = { action: 'transfer', artefactId: id, expectedOwnerId: id, newOwnerId: id }
    application.calls = []
    const standalone = await visit(session, '/artefacts/same', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams(saved).toString(),
    })
    expect(standalone.status).toBe(400)
    expect(application.calls).toEqual([])
    expect(await ownerOf(id)).toBe(owner.id)
    expect(await transfers(id)).toEqual([])
  })
})
