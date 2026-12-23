import { describe, expect, it } from 'vitest'
import access from '../docs/proposals/contextual-authority-v2/fixtures/access-and-ownership.json'
import { attributionReference } from '../src/core/attribution'
import { transferToRecipient } from '../src/core/delegated-transfer'
import { runOperation } from '../src/core/operation'
import { db } from './actor-projection-helpers'
import { contextualDirectory, type Directory } from './contextual-directory'
import { attached, contextualDocument } from './contextual-documents'
import { contextual, instance, type Sent, service } from './contextual-operation-harness'
import { audits, setupDelegatedOperations, signedIn, visit } from './delegated-operation-harness'
import { manage, setupStorage } from './http'

// Ownership transfer and recovery of contract version 2, from the real Manage pages
// (docs/proposals/contextual-authority-v2 §8).
setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const reference = async (subject: string) =>
  (await attributionReference(db, instance, { kind: 'human', subject })).memberId
const stored = async (id: string) => ({
  document: await db.prepare('SELECT * FROM artefacts WHERE id = ?').bind(id).first(),
  grants: (await db.prepare('SELECT * FROM artefact_grants WHERE artefact_id = ?').bind(id).all()).results,
  links: (await db.prepare('SELECT * FROM share_links WHERE artefact_id = ?').bind(id).all()).results,
})
// Everything a refusal could have written, but the operation's own lookup entry.
const everything = async () => ({
  artefacts: (await db.prepare('SELECT * FROM artefacts ORDER BY id').all()).results,
  members: (await db.prepare('SELECT * FROM members ORDER BY id').all()).results,
  audit: (await db.prepare("SELECT * FROM audit_log WHERE action <> 'authority.lookup'").all()).results,
})
const ownerOf = (id: string) =>
  db.prepare('SELECT owner_id FROM artefacts WHERE id = ?').bind(id).first<string>('owner_id')
const transfers = async (id: string) =>
  (
    await db
      .prepare(
        "SELECT detail_json AS detail FROM audit_log WHERE action = 'artefact.transfer' AND artefact_id = ?",
      )
      .bind(id)
      .all<{ detail: string }>()
  ).results.map(({ detail }) => JSON.parse(detail))
const lastAudit = async () => {
  const { operation, outcome, context, directory } = (await audits()).at(-1)?.detail ?? {}
  return [operation, outcome, context, directory]
}
const people = () => ({
  owner: { label: 'Owner Nine', contexts: [a] },
  next: { label: 'Recipient Ten', contexts: [a] },
  other: { label: 'Recipient Eleven', contexts: [a, b] },
  elsewhere: { label: 'Elsewhere Twelve', contexts: [b] },
  gone: { label: 'Inactive Thirteen', contexts: [a], status: 'inactive' as const },
  guest: { label: 'External Fourteen', contexts: [a], affiliation: 'external' as const },
  manager: { label: 'Manager Fifteen', contexts: [a], groups: ['grp-managers'] },
  admin: { label: 'Admin Sixteen', contexts: [b], admin: true },
})
const team = { reference: 'grp-managers', affiliation: 'internal', access: 'manager' } as const

async function installed(extra: Partial<Directory> = {}) {
  const directory: Directory & { people: Directory['people'] } = { people: people(), ...extra }
  const { target, sent } = contextualDirectory(directory)
  const session = (subject: string) => signedIn(`local-${subject}`, subject)
  const get = async (who: { cookie: string }, path: string) => {
    const response = await visit(who, path, {}, target)
    return { status: response.status, html: await response.text() }
  }
  const post = (who: { cookie: string }, slug: string, fields: Record<string, string>) =>
    visit(
      who,
      `/artefacts/${slug}/owner`,
      { method: 'POST', headers: { origin: manage }, body: new URLSearchParams(fields) },
      target,
    )
  // A form as the page renders it for the document `id`, recorded as owned by `from`.
  const form = async (id: string, to: string, from = 'owner') => ({
    ...(to === 'self' ? { action: 'recover' } : { action: 'transfer', recipient: JSON.stringify(to) }),
    artefactId: id,
    expectedOwnerId: await reference(from),
  })
  const asked = () => sent.filter(({ path }) => path.endsWith('/subjects'))
  return { directory, target, sent, session, get, post, form, asked }
}
// The badge of each row; the page repeats it for narrow screens.
const ownerStates = (html: string) =>
  html
    .split('<tr>')
    .slice(1)
    .flatMap((row) => row.match(/forge-badge[^>]*>([^<]+)</)?.[1] ?? [])
const refusedOn = (slug: string) => new RegExp(`^/artefacts/${slug}/owner\\?flash-id=`)

describe('the adopted transfer and recovery examples', () => {
  type Example = {
    id: string
    engine: {
      before: {
        artefacts: {
          id: string
          context: string
          owner: { subject: string }
          visibility: 'private' | 'public'
          internal_access: 'none' | 'reader' | 'editor' | 'manager'
          grants: { group: string; affiliation: 'internal' | 'external'; access: 'reader' }[]
        }[]
      }
      operation: {
        name: string
        actor: { subject: string }
        input: { text?: string; expected_owner?: { subject: string }; recipient?: { subject: string } }
      }
    }
    wire: { path: string; request: { operation_id: string }; response: { status: number; body: object } }[]
    expected: {
      outcome: string
      reason?: string
      rows?: { artefact: string; owner_state: string }[]
      choices?: string[]
      next_cursor?: string
      after?: string | { owner: { subject: string } }
      audit: { outcome: string; context: string | null; directory: string | null }[]
    }
  }
  const names = ['artefact.transfer', 'admin.recovery_page', 'transfer.search_subjects']
  const examples = (access as unknown as Example[]).filter(({ engine }) =>
    names.includes(engine.operation.name),
  )
  it('covers every one of them', () => expect(examples.map(({ id }) => id)).toHaveLength(12))

  it.each(examples.map((entry) => [entry.id, entry] as const))('%s', async (_, entry) => {
    const { engine, wire, expected } = entry
    const { name, actor, input } = engine.operation
    const ids: string[] = []
    for (const [at, seed] of engine.before.artefacts.entries())
      ids.push(
        await contextualDocument({
          slug: `doc-${at}`,
          context: seed.context,
          owner: seed.owner.subject,
          visibility: seed.visibility,
          internalAccess: seed.internal_access,
          grants: seed.grants.map(({ group, ...grant }) => ({ reference: group, ...grant })),
        }),
      )
    const own = <T>(value: T, { operation_id }: { operation_id: string }): T =>
      JSON.parse(JSON.stringify(value).replaceAll(wire[0].request.operation_id, operation_id))
    const { target, sent } = contextual(async (call: Sent) => {
      const { status, body } = wire[sent.length - 1].response
      return { status, body: own(body, call.body) }
    })
    const v2 = { ...target, config: { ...target.config, contractVersion: '2' as const } }
    const session = await signedIn('local', actor.subject)
    const before = await Promise.all(ids.map(stored))
    let init = {}
    let path = '/admin/owners'
    if (name === 'transfer.search_subjects') path = `/artefacts/doc-0/owner?query=${input.text}`
    if (input.recipient && input.expected_owner) {
      path = '/artefacts/doc-0/owner'
      const self = input.recipient.subject === actor.subject
      const body = new URLSearchParams({
        artefactId: ids[0],
        expectedOwnerId: await reference(input.expected_owner.subject),
        ...(self
          ? { action: 'recover' }
          : { action: 'transfer', recipient: JSON.stringify(input.recipient.subject) }),
      })
      init = { method: 'POST', headers: { origin: manage }, body }
    }
    const response = await visit(session, path, init, v2)
    const html = await response.text()

    expect(sent.map(({ path }) => path)).toEqual(wire.map(({ path }) => path))
    expect(sent.map(({ body }) => body)).toEqual(wire.map(({ request }, at) => own(request, sent[at].body)))
    const { outcome, context, directory } = expected.audit[0]
    expect((await lastAudit()).slice(1)).toEqual([outcome, context, directory])
    const status = { unavailable: 503, allowed: init === undefined || !('method' in init) ? 200 : 303 }
    if (outcome === 'denied') expect([303, 404]).toContain(response.status)
    else expect(response.status).toBe(status[outcome as keyof typeof status])
    const after = await Promise.all(ids.map(stored))
    if (typeof expected.after === 'object') {
      const [{ document, ...rest }] = after
      const [{ document: was, ...kept }] = before
      expect(rest).toEqual(kept)
      const owner_id = await reference(expected.after.owner.subject)
      expect(document).toEqual({ ...was, owner_id, updated_at: document?.updated_at })
    } else expect(after).toEqual(before)
    if (expected.rows)
      expect(ownerStates(html)).toEqual(
        expected.rows.map(({ owner_state }) =>
          owner_state === 'needs_recovery' ? 'Needs a new owner' : 'Can own it',
        ),
      )
    for (const choice of expected.choices ?? []) expect(html).toContain(`value="&quot;${choice}&quot;"`)
    if (expected.next_cursor) expect(html).toContain(`cursor=${expected.next_cursor}`)
  })
})

describe('contextual ownership transfer', () => {
  const owned = (slug = 'doc') =>
    contextualDocument({ slug, context: a, owner: 'owner', internalAccess: 'reader', grants: [team] })

  it('searches and confirms in the document’s context, one query per operation, and keeps the audience', async () => {
    const id = await owned()
    const app = await installed()
    const owner = await app.session('owner')
    expect((await app.get(owner, '/artefacts/doc')).html).toContain('href="/artefacts/doc/owner"')
    expect(app.asked()).toEqual([])
    const page = await app.get(owner, '/artefacts/doc/owner?query=e')
    expect(page.html).toContain('Recipient Ten')
    expect(page.html).toContain('attached to this document’s context')
    // The current owner, the ineligible and people of another context are no choice.
    for (const absent of ['Owner Nine', 'Elsewhere', 'Inactive', 'External', 'value="recover"'])
      expect(page.html).not.toContain(absent)
    const before = await stored(id)
    const response = await app.post(owner, 'doc', await app.form(id, 'next'))
    expect(response.status).toBe(303)
    const { document, grants, links } = await stored(id)
    const next = await reference('next')
    expect(document).toEqual({ ...before.document, owner_id: next, updated_at: document?.updated_at })
    expect({ grants, links }).toEqual({ grants: before.grants, links: before.links })
    expect(await transfers(id)).toEqual([{ from: await reference('owner'), to: next }])
    expect(app.sent.map(({ path }) => path.split('/').at(-1))).toEqual([
      'actor',
      'actor',
      'subjects',
      'actor',
      'subjects',
    ])
    expect(await lastAudit()).toEqual(['manage.transfer', 'allowed', a, 'subjects.describe'])
    // The former owner keeps only what the audience gives them, and cannot repeat the form.
    expect((await app.post(owner, 'doc', await app.form(id, 'owner', 'next'))).status).toBe(404)
    expect(await ownerOf(id)).toBe(next)
  })

  it.each([
    ['active but attached only elsewhere', 'elsewhere'],
    ['inactive', 'gone'],
    ['external', 'guest'],
    ['unknown', 'nobody'],
    ['a service', 'svc-3001'],
  ])('refuses neutrally a recipient who is %s', async (_, subject) => {
    const id = await owned()
    const app = await installed()
    for (const who of ['owner', 'admin']) {
      const session = await app.session(who)
      const before = await everything()
      const response = await app.post(session, 'doc', await app.form(id, subject))
      expect(response.headers.get('location')).toMatch(refusedOn('doc'))
      expect(await everything()).toEqual(before)
      expect(await lastAudit()).toEqual(['manage.transfer', 'denied', a, 'subjects.describe'])
      const { html } = await app.get(session, String(response.headers.get('location')))
      expect(html).toContain('This person cannot receive the artefact.')
      expect(html).not.toMatch(/Elsewhere Twelve|Inactive Thirteen|External Fourteen/)
    }
  })

  it('serves only the effective owner or a global administrator, and asks about nobody otherwise', async () => {
    const id = await owned()
    const app = await installed()
    const refused = async (who: string, slug = 'doc') => {
      const session = { cookie: `__Host-forge-session=cookie-local-${who}` }
      expect((await app.get(session, `/artefacts/${slug}/owner`)).status).toBe(404)
      for (const to of ['next', 'self'])
        expect((await app.post(session, slug, await app.form(id, to))).status).toBe(404)
      expect(app.asked()).toEqual([])
      expect(await ownerOf(id)).toBe(await reference('owner'))
    }
    await app.session('manager')
    await app.session('owner')
    await refused('manager')
    app.directory.people.manager = { label: 'Scoped', contexts: [attached(a, { create: true })] }
    await refused('manager')
    // Detached here while active elsewhere, even as a Manager through the audience.
    app.directory.people.owner = { label: 'Owner', contexts: [b], groups: ['grp-managers'] }
    await refused('owner')
    app.directory.people.owner = { label: 'Owner', contexts: [a], status: 'inactive' }
    await refused('owner')
    // Losing only the power to create changes nothing; attached again, the recorded owner may transfer.
    app.directory.people.owner = { label: 'Owner', contexts: [a] }
    const back = { cookie: '__Host-forge-session=cookie-local-owner' }
    expect((await app.post(back, 'doc', await app.form(id, 'next'))).status).toBe(303)
    expect(await ownerOf(id)).toBe(await reference('next'))
    // Back in the context after the transfer, the former owner displaces nobody.
    app.directory.people.owner = { label: 'Owner', contexts: [attached(a, { create: true })] }
    expect((await app.get(back, '/artefacts/doc/owner')).status).toBe(404)
    expect(await ownerOf(id)).toBe(await reference('next'))
  })

  it('never lets a service act as an administrator', async () => {
    const id = await owned()
    const administration = { global: true, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts: [] }
    const { target, sent } = contextual(({ body }: Sent) => ({ body: { ...body, facts } }))
    const v2 = { ...target, config: { ...target.config, contractVersion: '2' as const } }
    const expectedOwnerId = await reference('owner')
    const change = { newOwner: { subject: 'next' }, expectedOwnerId, artefactId: id }
    const attempt = runOperation(v2, 'transfer', service, (context) =>
      transferToRecipient(v2, context, 'doc', change),
    )
    await expect(attempt).rejects.toMatchObject({ code: 'forbidden' })
    expect(sent).toHaveLength(1)
    expect(await ownerOf(id)).toBe(expectedOwnerId)
  })

  it('recovers to the administrator only once their own attachment is confirmed', async () => {
    const id = await owned()
    const app = await installed()
    app.directory.people.owner = { label: 'Owner Nine', contexts: [b] }
    const admin = await app.session('admin')
    expect((await app.get(admin, '/artefacts/doc/owner')).html).toContain('value="recover"')
    const before = await everything()
    const form = await app.form(id, 'self')
    app.sent.length = 0
    expect((await app.post(admin, 'doc', form)).headers.get('location')).toMatch(refusedOn('doc'))
    expect(app.asked().map(({ body }) => body.describe)).toEqual([
      [{ kind: 'human', subject: 'admin', context: a }],
    ])
    expect(await everything()).toEqual(before)
    app.directory.people.admin.contexts = [a]
    app.sent.length = 0
    expect((await app.post(admin, 'doc', form)).status).toBe(303)
    expect(app.sent).toHaveLength(2)
    expect(await ownerOf(id)).toBe(await reference('admin'))
    // The returning owner is no longer the recorded one.
    app.directory.people.owner = { label: 'Owner Nine', contexts: [a] }
    expect((await app.get(await app.session('owner'), '/artefacts/doc/owner')).status).toBe(404)
  })

  type Reply = { status?: number; body: Record<string, unknown> }
  const altered = (change: (entry: Record<string, unknown>) => object[]) => (reply: Reply) => ({
    body: { ...reply.body, subjects: (reply.body.subjects as Record<string, unknown>[]).flatMap(change) },
  })
  it.each([
    ['missing', altered(() => [])],
    ['duplicate', altered((entry) => [entry, entry])],
    ['about someone else', altered((entry) => [{ ...entry, subject: 'other' }])],
    ['about another context', altered((entry) => [{ ...entry, context: b }])],
    ['about a service', altered((entry) => [{ ...entry, kind: 'service' }])],
    ['carrying a contact field', altered((entry) => [{ ...entry, email: 'ten@people.example' }])],
    ['without a name', altered(({ label: _, ...entry }) => [entry])],
    ['eligible but unknown', altered(({ label: _, ...entry }) => [{ ...entry, known: false }])],
    ['of another operation', ({ body }: Reply) => ({ body: { ...body, operation_id: 'op-other' } })],
    ['in version 1', ({ body }: Reply) => ({ body: { ...body, contract_version: '1' } })],
    ['shaped as a search', ({ body }: Reply) => ({ body: { ...body, context: a, next_cursor: null } })],
    ['an outage', () => ({ status: 503, body: {} })],
  ] as [string, NonNullable<Directory['distort']>][])(
    'refuses temporarily, and writes nothing, when the answer is %s',
    async (_, distort) => {
      const id = await owned()
      const app = await installed({ distort })
      for (const who of ['owner', 'admin']) {
        const session = await app.session(who)
        const before = await everything()
        const response = await app.post(session, 'doc', await app.form(id, 'next'))
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.text()).not.toMatch(/Recipient Ten|ten@people|next/)
        expect(await everything()).toEqual(before)
        expect(await lastAudit()).toEqual(['manage.transfer', 'unavailable', a, 'subjects.describe'])
      }
    },
  )

  it('refuses a visibility the actor’s own facts contradict', async () => {
    const id = await owned()
    const hidden = altered(({ kind, subject, context }) => [{ kind, subject, context, discoverable: false }])
    const app = await installed({ distort: hidden })
    // Hidden from an owner is an answer; hidden from an administrator is not one.
    const owner = await app.session('owner')
    expect((await app.post(owner, 'doc', await app.form(id, 'next'))).status).toBe(303)
    const admin = await app.session('admin')
    expect((await app.post(admin, 'doc', await app.form(id, 'next'))).status).toBe(503)
    app.directory.distort = altered(({ label: _, ...entry }) => [
      { ...entry, known: false, eligible_owner: false },
    ])
    expect((await app.post(owner, 'doc', await app.form(id, 'next'))).status).toBe(503)
    expect(await ownerOf(id)).toBe(await reference('owner'))
  })

  it.each([
    ['holds someone else', altered((entry) => [{ ...entry, eligible_owner: false }])],
    ['holds another context', altered((entry) => [{ ...entry, context: b }])],
    ['repeats a person', altered((entry) => [entry, entry])],
    ['adds a contact field', altered((entry) => [{ ...entry, phone: '0' }])],
    ['is about another context', ({ body }: Reply) => ({ body: { ...body, context: b } })],
    ['has no cursor', ({ body: { next_cursor: _, ...body } }: Reply) => ({ body })],
  ] as [string, NonNullable<Directory['distort']>][])('shows no search page that %s', async (_, distort) => {
    await owned()
    const app = await installed({ distort })
    const { status, html } = await app.get(await app.session('owner'), '/artefacts/doc/owner')
    expect(status).toBe(503)
    expect(html).not.toContain('Recipient')
    expect(await lastAudit()).toEqual(['manage.transfer_recipients', 'unavailable', a, 'subjects.search'])
  })

  it('accepts back the long cursor and subject the application issued', async () => {
    const id = await owned()
    const cursor = 'c'.repeat(300)
    const subject = 's'.repeat(300)
    const app = await installed({
      distort: (reply, { body }) =>
        'search' in body ? { body: { ...reply.body, next_cursor: cursor } } : reply,
    })
    app.directory.people[subject] = { label: 'Long', contexts: [a] }
    const owner = await app.session('owner')
    const { html } = await app.get(owner, '/artefacts/doc/owner')
    expect(html).toContain(`cursor=${cursor}`)
    app.directory.distort = (reply, { body }) =>
      'search' in body ? { body: { ...reply.body, subjects: [], next_cursor: null } } : reply
    expect((await app.get(owner, `/artefacts/doc/owner?cursor=${cursor}`)).status).toBe(200)
    expect((await app.post(owner, 'doc', await app.form(id, subject))).status).toBe(303)
    expect(await ownerOf(id)).toBe(await reference(subject))
  })

  it('lets the application withdraw its last administrator and name one again', async () => {
    const id = await owned()
    const app = await installed()
    const admin = await app.session('admin')
    const form = await app.form(id, 'next')
    app.directory.people.admin.admin = false
    expect((await app.get(admin, '/admin/owners')).status).toBe(403)
    expect((await app.post(admin, 'doc', form)).status).toBe(404)
    expect(await ownerOf(id)).toBe(await reference('owner'))
    app.directory.people.admin.admin = true
    expect((await app.get(admin, '/admin/owners')).status).toBe(200)
    expect((await app.post(admin, 'doc', form)).status).toBe(303)
    expect(await ownerOf(id)).toBe(await reference('next'))
  })

  it('pages through a search with the application’s cursor', async () => {
    await owned()
    const app = await installed()
    for (let at = 0; at < 21; at++)
      app.directory.people[`many-${at}`] = { label: `Many ${at}`, contexts: [a] }
    const owner = await app.session('owner')
    const first = await app.get(owner, '/artefacts/doc/owner?query=many')
    expect(first.html.match(/name="recipient"/g)).toHaveLength(20)
    expect(first.html).toContain('cursor=20')
    const last = await app.get(owner, '/artefacts/doc/owner?query=many&cursor=20')
    expect(last.html.match(/name="recipient"/g)).toHaveLength(1)
    expect(app.asked().at(-1)?.body).toMatchObject({
      context: a,
      search: { text: 'many', limit: 20, cursor: '20' },
    })
  })

  it('treats a name as the application’s, whatever it contains, and never records it', async () => {
    const id = await owned()
    const app = await installed()
    const contact = 'Ten <ten@people.example>'
    app.directory.people.next.label = contact
    const owner = await app.session('owner')
    expect((await app.get(owner, '/artefacts/doc/owner?query=ten')).html).toContain('ten@people.example')
    // Another name in the final answer changes neither the person nor their eligibility.
    app.directory.people.next.label = 'Owner Nine'
    expect((await app.post(owner, 'doc', await app.form(id, 'next'))).status).toBe(303)
    expect(await ownerOf(id)).toBe(await reference('next'))
    const written = JSON.stringify([await everything(), await audits()])
    expect(written).not.toMatch(/ten@people|Owner Nine|eligible/)
  })

  it('commits nothing when the document, its owner or the session changes during the confirmation', async () => {
    const id = await owned()
    const app = await installed()
    const owner = await app.session('owner')
    const admin = await app.session('admin')
    const rival = await attributionReference(db, instance, { kind: 'human', subject: 'other' })
    await rival.ensure.run()
    const run =
      (sql: string, ...values: string[]) =>
      async () => {
        await db
          .prepare(sql)
          .bind(...values)
          .run()
      }
    const attempt = async (
      who: { cookie: string },
      during: () => Promise<unknown>,
      undo: () => Promise<unknown>,
    ) => {
      const form = await app.form(id, 'next')
      app.directory.during = during
      const { status } = await app.post(who, 'doc', form)
      app.directory.during = undefined
      expect(await transfers(id)).toEqual([])
      expect(
        await db
          .prepare('SELECT id FROM members WHERE id = ?')
          .bind(await reference('next'))
          .first(),
      ).toBeNull()
      await undo()
      return status
    }
    const own = (memberId: string) => run('UPDATE artefacts SET owner_id = ? WHERE id = ?', memberId, id)
    const restore = own(await reference('owner'))
    expect(await attempt(owner, own(rival.memberId), restore)).toBe(404)
    expect(await attempt(admin, own(rival.memberId), restore)).toBe(303)
    expect((await lastAudit())[1]).toBe('denied')
    const trash = run('UPDATE artefacts SET deleted_at = 1 WHERE id = ?', id)
    const untrash = run('UPDATE artefacts SET deleted_at = NULL WHERE id = ?', id)
    expect(await attempt(admin, trash, untrash)).toBe(404)
    const move = run("UPDATE artefacts SET slug = 'moved' WHERE id = ?", id)
    const replace = async () => {
      await move()
      await contextualDocument({ slug: 'doc', context: a, owner: 'owner' })
    }
    const restoreSlug = async () => {
      await run("UPDATE artefacts SET slug = 'successor' WHERE slug = 'doc'")()
      await run("UPDATE artefacts SET slug = 'doc' WHERE id = ?", id)()
    }
    expect(await attempt(admin, replace, restoreSlug)).toBeGreaterThanOrEqual(303)
    const end = run("UPDATE sessions SET revoked_at = 1 WHERE member_id = 'local-owner'")
    expect(await attempt(owner, end, async () => {})).toBeGreaterThanOrEqual(400)
    expect(await ownerOf(id)).toBe(await reference('owner'))
    const others = await db.prepare('SELECT DISTINCT owner_id FROM artefacts').all()
    expect(others.results).toEqual([{ owner_id: await reference('owner') }])
  })

  it('refuses a transfer when another one completed meanwhile, even back to the same owner', async () => {
    const id = await owned()
    const app = await installed()
    const admin = await app.session('admin')
    const give = async (to: string, from = 'owner') => {
      await app.post(admin, 'doc', await app.form(id, to, from))
      expect(await ownerOf(id)).toBe(await reference(to))
    }
    const afterwards = (change: () => Promise<unknown>) => {
      app.directory.during = async () => {
        app.directory.during = undefined
        await change()
      }
    }
    // The owner's own request is waiting while the document leaves and returns.
    const pending = await app.form(id, 'next')
    afterwards(async () => {
      await give('other')
      await give('owner', 'other')
    })
    await app.post(await app.session('owner'), 'doc', pending)
    expect(await ownerOf(id)).toBe(await reference('owner'))
    expect((await lastAudit())[1]).toBe('denied')
    // A form already stale when submitted, whose owner returns before the write.
    const stale = await app.form(id, 'next')
    await give('other')
    afterwards(() => give('owner', 'other'))
    await app.post(admin, 'doc', stale)
    expect(await ownerOf(id)).toBe(await reference('owner'))
    expect((await lastAudit())[1]).toBe('denied')
    expect(await transfers(id)).toHaveLength(4)
    // Submitted afresh, the same choice is accepted.
    await give('next')
  })

  it('lets exactly one of two simultaneous transfers win', async () => {
    const id = await owned()
    const app = await installed()
    const owner = await app.session('owner')
    const admin = await app.session('admin')
    // Both are confirmed before either writes.
    const both = Promise.withResolvers<void>()
    let waiting = 0
    app.directory.during = () => {
      if (++waiting === 2) both.resolve()
      return both.promise
    }
    await Promise.all([
      app.post(owner, 'doc', await app.form(id, 'next')),
      app.post(admin, 'doc', await app.form(id, 'other')),
    ])
    expect(waiting).toBe(2)
    const done = await transfers(id)
    expect(done).toHaveLength(1)
    expect(await ownerOf(id)).toBe(done[0].to)
    const outcomes = (await audits()).map(({ detail }) => detail.outcome)
    expect(outcomes.sort()).toEqual(['allowed', 'denied'])
  })

  it('refuses the slug once it names a document of another context', async () => {
    const id = await owned()
    const app = await installed()
    const admin = await app.session('admin')
    const { fetch } = app.target.config.authorityChannel as { fetch: typeof globalThis.fetch }
    let swapped = false
    app.target.config.authorityChannel = {
      async fetch(input: RequestInfo | URL, init?: RequestInit) {
        if (!swapped) {
          swapped = true
          await db.prepare("UPDATE artefacts SET slug = 'moved' WHERE id = ?").bind(id).run()
          await contextualDocument({ slug: 'doc', context: b, owner: 'owner' })
        }
        return fetch(input as string, init)
      },
    } as typeof app.target.config.authorityChannel
    expect((await app.get(admin, '/artefacts/doc/owner')).status).toBe(409)
    expect(app.asked()).toEqual([])
    expect(await lastAudit()).toEqual(['manage.transfer_recipients', 'denied', a, null])
  })

  it('gives no owner to a document without a context, even through an administrator', async () => {
    const id = await contextualDocument({ slug: 'old', context: null, owner: 'owner' })
    const app = await installed()
    app.directory.people.admin.contexts = [a, b]
    await db.prepare("UPDATE revisions SET entry_path = 'index.html'").run()
    const admin = await app.session('admin')
    const detail = await app.get(admin, '/artefacts/old')
    expect([detail.status, detail.html.includes('/artefacts/old/owner')]).toEqual([200, false])
    expect((await app.get(admin, '/artefacts/old/owner')).status).toBe(404)
    for (const to of ['next', 'self'])
      expect((await app.post(admin, 'old', await app.form(id, to))).status).toBe(404)
    expect(app.asked()).toEqual([])
    expect(await ownerOf(id)).toBe(await reference('owner'))
  })
})

describe('the recovery listing', () => {
  it('tells the state of the owners of its page only, in one description, and changes nothing', async () => {
    const app = await installed()
    const seeds = [
      ['d1', a, 'owner'],
      ['d2', b, 'owner'],
      ['d3', a, 'gone'],
      ['d4', a, 'nobody'],
      ['d5', a, 'owner'],
      ['d6', null, 'owner'],
    ] as const
    for (const [slug, context, owner] of seeds) await contextualDocument({ slug, context, owner })
    const admin = await app.session('admin')
    const before = await everything()
    const { status, html } = await app.get(admin, '/admin/owners')
    expect(status).toBe(200)
    const [can, needs, unknown] = ['Can own it', 'Needs a new owner', 'Unknown']
    expect(ownerStates(html)).toEqual([can, needs, needs, needs, can, unknown])
    expect(app.asked().map(({ body }) => body.describe)).toEqual([
      [
        { kind: 'human', subject: 'owner', context: a },
        { kind: 'human', subject: 'owner', context: b },
        { kind: 'human', subject: 'gone', context: a },
        { kind: 'human', subject: 'nobody', context: a },
      ],
    ])
    expect(html).toContain('href="/artefacts/d2/owner"')
    expect(html).not.toContain('href="/artefacts/d6/owner"')
    expect(html).toContain('aria-current="page"')
    expect(await everything()).toEqual(before)
    expect(await lastAudit()).toEqual(['manage.ownership_recovery', 'allowed', null, 'subjects.describe'])
  })

  it('declares no ownership lost when the description cannot be used', async () => {
    const app = await installed()
    await contextualDocument({ slug: 'doc', context: a, owner: 'gone' })
    await contextualDocument({ slug: 'doc-2', context: a, owner: 'owner' })
    const admin = await app.session('admin')
    const partial: Directory['distort'] = ({ body }) => ({
      body: { ...body, subjects: (body.subjects as object[]).slice(1) },
    })
    const outage: Directory['distort'] = () => ({ status: 503, body: {} })
    for (const distort of [partial, outage]) {
      app.directory.distort = distort
      const { status, html } = await app.get(admin, '/admin/owners')
      expect(status).toBe(503)
      expect(html).not.toMatch(/Needs a new owner|Unknown|Inactive Thirteen|doc-2/)
      expect((await lastAudit())[1]).toBe('unavailable')
    }
  })

  it('bounds each page to 50 owners and resumes after the last one', async () => {
    const app = await installed()
    for (let at = 10; at < 61; at++)
      await contextualDocument({ slug: `d${at}`, context: a, owner: `someone-${at}` })
    const admin = await app.session('admin')
    const first = await app.get(admin, '/admin/owners')
    expect(ownerStates(first.html)).toHaveLength(50)
    expect(first.html).toContain('/admin/owners?cursor=d59')
    const last = await app.get(admin, '/admin/owners?cursor=d59')
    expect(ownerStates(last.html)).toHaveLength(1)
    expect(last.html).not.toContain('cursor=')
    expect(app.asked().map(({ body }) => (body.describe as object[]).length)).toEqual([50, 1])
  })

  it('asks nothing for an empty page, and serves nobody but a global administrator', async () => {
    const app = await installed()
    const admin = await app.session('admin')
    expect((await app.get(admin, '/admin/owners')).html).toContain('No documents.')
    await contextualDocument({ slug: 'doc', context: a, owner: 'owner' })
    const owner = await app.session('owner')
    const { status, html } = await app.get(owner, '/admin/owners')
    expect(status).toBe(403)
    expect(html).not.toContain('/artefacts/doc')
    expect((await app.get(owner, '/artefacts')).html).not.toContain('href="/admin/owners"')
    expect(app.asked()).toEqual([])
  })
})
