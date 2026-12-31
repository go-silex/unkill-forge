import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env, Runtime } from '../src/config'
import { db } from './actor-projection-helpers'
import { createToken, state } from './conformance-fixture'
import { audits, environment, mcp, runtime, sha256, toolResult, visit } from './delegated-operation-harness'
import { type Browser, documentPage, navigation, read, setupStorage, runtime as start } from './http'
import { authorize, tokens as issued } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// The nine examples of the contract, IR-01 to IR-09, on the ordinary Worker with an empty database.
// `delegatedConformance(name, connect)` registers them against any application: Forge sends its real requests
// through the `fetch` that `connect` returns, and the application answers for the policy last committed.
// Nothing here is part of the Worker, and nothing leaves the process.

const installation = {
  mode: 'contextual-inherited',
  contractVersion: '3',
  instance: 'forge-inherited-example',
  application: 'https://app.example',
  identitySource: 'team',
}
// The same installation over the private channel to a Worker of that name.
export const privateInstallation = (service: string) => ({
  ...installation,
  service,
  application: `https://${service}.invalid`,
})

type Rank = 'none' | 'reader' | 'editor' | 'manager'
export type Attachment = {
  ref: string
  kind: 'unit' | 'aggregate'
  create: boolean
  inherited_rank: Rank
  target_internal: boolean
  open_identified: boolean
  open_anonymous: boolean
}
// `subject` is the OIDC subject. A context that is not listed is a detachment.
export type PolicyPerson = {
  label: string
  affiliation: 'internal' | 'external'
  admin: boolean
  groups: string[]
  contexts: Attachment[]
}
type PolicyGroup = { label: string; affiliation: 'internal' | 'external' }
// The whole policy of the application at one moment. Its groups are active, visible to every person and
// eligible in every context.
export type Policy = { people: Record<string, PolicyPerson>; groups: Record<string, PolicyGroup> }
export type DelegatedApplication = {
  // Set when `channel` is a Service binding: the name of the Worker behind it.
  service?: string
  channel: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> }
  // Replaces the policy: every later answer comes from this one, whole.
  commit(policy: Policy): void | Promise<void>
}

const C = 'ctx-unit-c'
const Z = 'ctx-unit-z'
const G = 'grp-guild'
const E = 'grp-east'
const F = 'grp-far'
const A = 'user-ada'
const B = 'user-ben'
const D = 'user-dee'
const X = 'user-xen'
const root = 'user-root'

const at = (ref: string, inherited_rank: Rank, held: Partial<Attachment> = {}): Attachment => ({
  ref,
  kind: 'unit',
  create: false,
  inherited_rank,
  target_internal: false,
  open_identified: false,
  open_anonymous: false,
  ...held,
})
const person = (label: string, contexts: Attachment[], change: Partial<PolicyPerson> = {}) => ({
  label,
  affiliation: 'internal' as const,
  admin: false,
  groups: [],
  contexts,
  ...change,
})
const creating = { create: true, target_internal: true }
const baseline = (): Policy => ({
  people: {
    [A]: person('Ada', [at(C, 'editor', creating)]),
    [B]: person('Ben', [at(C, 'reader')]),
    [D]: person('Dee', [at(C, 'manager')]),
    [X]: person('Xen', [], { affiliation: 'external', groups: [E] }),
    [root]: person('Root', [], { admin: true }),
  },
  groups: {
    [G]: { label: 'Guild', affiliation: 'internal' },
    [E]: { label: 'East partners', affiliation: 'external' },
    [F]: { label: 'Far partners', affiliation: 'external' },
  },
})

type Body = Record<string, unknown> & { facts: { contexts: Record<string, unknown>[] } }
type Distort = (body: Body) => unknown
const files = [{ path: 'index.html', content: '<p>first</p>' }]
const edited = [{ path: 'index.html', content: '<p>second</p>' }]
const slug = 'guide'

async function open(connect: () => DelegatedApplication | Promise<DelegatedApplication>) {
  const application = await connect()
  const policy = baseline()
  await application.commit(policy)
  const calls: { path: string; body: Record<string, unknown> }[] = []
  const wire: { distort?: Distort } = {}
  const channel = {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) })
      const response = await application.channel.fetch(input, init)
      if (!wire.distort) return response
      return Response.json(await wire.distort(await response.json()), { status: response.status })
    },
  }
  const env: Env = {
    ...environment,
    AUTHORITY: JSON.stringify(
      application.service === undefined ? installation : privateInstallation(application.service),
    ),
    AUTHORITY_CHANNEL: channel,
  }
  const target: Runtime = { ...runtime, env }
  const send = start(env)
  const browsers = new Map<string, Browser>()
  const tokens = new Map<string, string>()
  const browser = async (subject: string) => {
    const known = browsers.get(subject) ?? (await mockProvider().signedIn(send, subject))
    browsers.set(subject, known)
    return known
  }
  // Only an internal person creates a token of their own; an external one consents to a connection.
  const connected = async (person: Browser) =>
    (await issued(await (await authorize(send, person, false)).exchange())).access_token
  const token = async (subject: string) => {
    const known =
      tokens.get(subject) ??
      (await (policy.people[subject].affiliation === 'external'
        ? connected(await browser(subject))
        : createToken(await browser(subject), target)))
    tokens.set(subject, known)
    return known
  }
  const call = async (subject: string, name: string, args: object = {}) =>
    toolResult(await mcp(await token(subject), name, args, undefined, target))
  const listed = async (subject: string) => {
    const response = await mcp(await token(subject), '', {}, 'tools/list', target)
    const { result } = await response.json<{ result: { tools: { name: string; inputSchema: object }[] } }>()
    return result.tools
  }
  // The rank each surface gives, or its refusal: the catalogue, a direct read, the file and the Manage page.
  const seen = async (subject: string) => {
    const list = await call(subject, 'list_artefacts')
    expect(list.isError).toBe(false)
    const detail = await call(subject, 'get_artefact', { slug })
    const file = await call(subject, 'read_file', { slug, path: 'index.html' })
    const page = await visit(
      { cookie: (await browser(subject)).cookieHeader() },
      documentPage(slug),
      {},
      target,
    )
    await page.arrayBuffer()
    const listed = list.value.artefacts.some((row: { slug: string }) => row.slug === slug)
    expect([listed, !file.isError, page.status]).toEqual(
      detail.isError ? [false, false, 404] : [true, true, 200],
    )
    return detail.isError ? detail.value.error : detail.value.access
  }
  const edit = (subject: string) => call(subject, 'publish', { slug, files: edited, mode: 'replace' })
  // An audience with nothing to change: what only a Manager may submit, without writing anything.
  const manage = (subject: string) => call(subject, 'set_audience', { slug, visibility: 'private' })
  const share = async (subject: string, groups: object[]) => {
    const shown = await call(subject, 'set_audience', { slug, groups })
    expect(shown.value.reason).toBe('audience_changed')
    const { presentation } = shown.value.audience
    return call(subject, 'set_audience', { slug, groups, presentation })
  }
  // Submits the owner form of Manage and returns its status.
  const transfer = async (from: string, to: string) => {
    const document = await db
      .prepare('SELECT id, owner_id FROM artefacts WHERE slug = ?')
      .bind(slug)
      .first<{ id: string; owner_id: string }>()
    if (!document) throw new Error('Expected the document')
    const { status } = await (await browser(from)).post(`/artefacts/${slug}/owner`, {
      action: 'transfer',
      recipient: JSON.stringify(to),
      artefactId: document.id,
      expectedOwnerId: document.owner_id,
    })
    return status
  }
  // Runs refused operations: they write nothing but their audit entries.
  const unchanged = async <T>(work: () => Promise<T>) => {
    const before = await state()
    const result = await work()
    expect(await state()).toEqual(before)
    return result
  }
  const commit = (people: Record<string, PolicyPerson>) => {
    Object.assign(policy.people, people)
    return application.commit(policy)
  }
  const first = async () => {
    const published = await call(A, 'publish', { slug, files })
    expect(published).toMatchObject({ isError: false, value: { revision: 1 } })
    // Signs everyone in now, so that later comparisons see operations alone.
    for (const subject of Object.keys(policy.people)) await token(subject)
    return published.value
  }
  return {
    calls,
    wire,
    target,
    send,
    browser,
    call,
    listed,
    seen,
    edit,
    manage,
    share,
    transfer,
    unchanged,
    commit,
    first,
  }
}

const refused = (error: string, reason?: string) => ({
  isError: true,
  value: reason === undefined ? { error } : { error, reason },
})
const rankInsufficient = refused('forbidden')
const powerMissing = refused('forbidden', 'power_missing')
const fixed = refused('invalid_input', 'inherited_access_fixed')
const unavailable = { isError: true, value: { error: 'unavailable', retryable: true } }

const stored = async () => ({
  document: await db
    .prepare(
      'SELECT visibility, internal_access, context_ref, current_revision FROM artefacts WHERE slug = ?',
    )
    .bind(slug)
    .first(),
  grants: (
    await db
      .prepare('SELECT delegated_group AS reference, access FROM artefact_grants ORDER BY delegated_group')
      .all()
  ).results,
  links: await db.prepare('SELECT count(*) FROM share_links').first('count(*)'),
})
const alone = {
  document: { visibility: 'private', internal_access: 'none', context_ref: C, current_revision: 1 },
  grants: [],
  links: 0,
}
const outcomes = async (from: number) =>
  (await audits()).slice(from).map(({ detail }) => [detail.outcome, detail.contract_version])
const owner = () =>
  db
    .prepare('SELECT m.delegated_subject AS subject FROM artefacts a JOIN members m ON m.id = a.owner_id')
    .first('subject')

export function delegatedConformance(
  name: string,
  connect: () => DelegatedApplication | Promise<DelegatedApplication>,
) {
  setupStorage()
  setupOidc()
  afterEach(() => vi.restoreAllMocks())

  describe(`delegated authority with ${name}`, () => {
    it('IR-01, IR-02: two people differ on one document, and both change without a write to it', async () => {
      const forge = await open(connect)
      const published = await forge.first()
      expect(published).toMatchObject({ context: C, audience: { visibility: 'private', groups: [] } })
      expect(published.audience).not.toHaveProperty('internalAccess')
      expect(await stored()).toEqual(alone)

      await forge.unchanged(async () => {
        expect(await forge.seen(B)).toBe('reader')
        expect(await forge.edit(B)).toMatchObject(rankInsufficient)
        expect(await forge.seen(D)).toBe('manager')
        expect((await forge.manage(D)).isError).toBe(false)
        expect([403, 404]).toContain(await forge.transfer(D, D))
      })

      await forge.unchanged(async () => {
        await forge.commit({
          [B]: person('Ben', [at(C, 'none')]),
          [D]: person('Dee', [at(C, 'editor')]),
        })
        expect(await forge.seen(B)).toBe('not_found')
        expect(await forge.seen(D)).toBe('editor')
        expect(await forge.manage(D)).toMatchObject(rankInsufficient)
      })
      expect(await stored()).toEqual(alone)
      expect(await forge.edit(D)).toMatchObject({ isError: false, value: { revision: 2 } })

      const sent = new Set(forge.calls.map(({ path }) => path))
      expect(sent).toContain('/forge-authority/v3/actor')
      for (const path of sent) expect(path).toMatch(/^\/forge-authority\/v3\/(actor|groups|subjects)$/)
      for (const { body } of forge.calls)
        expect(body).toMatchObject({ contract_version: '3', instance: installation.instance })
      for (const { detail } of await audits()) {
        expect(detail).toMatchObject({ contract_version: '3' })
        expect(JSON.stringify(detail)).not.toMatch(/inherited_rank|contexts|"groups"/)
      }
    })

    it('IR-03: an explicit grant outlives a lost rank, until it is removed', async () => {
      const forge = await open(connect)
      await forge.first()
      expect((await forge.share(D, [{ reference: G, access: 'reader' }])).isError).toBe(false)
      const granted = { ...alone, grants: [{ reference: G, access: 'reader' }] }
      expect(await stored()).toEqual(granted)
      await forge.commit({ [B]: person('Ben', [at(C, 'reader')], { groups: [G] }) })
      expect(await forge.seen(B)).toBe('reader')
      await forge.commit({ [B]: person('Ben', [at(C, 'none')], { groups: [G] }) })
      await forge.unchanged(async () => {
        expect(await forge.seen(B)).toBe('reader')
        expect(await forge.edit(B)).toMatchObject(rankInsufficient)
      })
      expect(await stored()).toEqual(granted)
      expect((await forge.share(D, [])).isError).toBe(false)
      expect(await forge.seen(B)).toBe('not_found')
    })

    it('IR-04: ownership needs the attachment alone, and administration opens nothing', async () => {
      const forge = await open(connect)
      await forge.first()
      await forge.commit({ [A]: person('Ada', [at(C, 'none')]) })
      await forge.unchanged(async () => {
        expect(await forge.seen(A)).toBe('manager')
        expect(await forge.call(A, 'publish', { slug: 'other', files, context: C })).toMatchObject(
          refused('forbidden', 'context_not_allowed'),
        )
        const page = await (await forge.browser(A)).request(`/artefacts/${slug}/owner`, {
          headers: navigation,
        })
        expect(page.status).toBe(200)
      })
      await forge.commit({ [A]: person('Ada', []) })
      await forge.unchanged(async () => {
        expect(await forge.seen(A)).toBe('not_found')
        expect(await owner()).toBe(A)
        expect(await forge.seen(root)).toBe('manager')
        expect(await forge.call(root, 'set_visibility', { slug, visibility: 'public' })).toMatchObject(
          powerMissing,
        )
        expect(await forge.call(root, 'create_share_link', { slug })).toMatchObject(powerMissing)
      })
      expect(await forge.transfer(root, B)).toBe(303)
      expect(await owner()).toBe(B)
    })

    it('IR-04: an owner without rank or power may still transfer', async () => {
      const forge = await open(connect)
      await forge.first()
      await forge.commit({ [A]: person('Ada', [at(C, 'none')]) })
      expect(await forge.transfer(A, D)).toBe(303)
      expect(await owner()).toBe(D)
      expect(await forge.seen(A)).toBe('not_found')
    })

    it('IR-05: private is not an exception to the inherited ranks', async () => {
      const forge = await open(connect)
      await forge.first()
      await forge.unchanged(async () => {
        expect((await forge.manage(A)).isError).toBe(false)
        expect((await forge.call(A, 'set_visibility', { slug, visibility: 'private' })).isError).toBe(false)
        const anonymous = await forge.send(new URL(`/a/${slug}/`, read), { headers: navigation })
        expect(anonymous.status).not.toBe(200)
        expect(await anonymous.text()).not.toContain('first')
        expect(await forge.seen(B)).toBe('reader')
        expect(await forge.seen(D)).toBe('manager')
      })
      expect(await stored()).toEqual(alone)
      await forge.commit({ [A]: person('Ada', [at(C, 'manager', { ...creating, open_anonymous: true })]) })
      for (const visibility of ['public', 'private'])
        expect((await forge.call(A, 'set_visibility', { slug, visibility })).isError).toBe(false)
      expect(await forge.seen(B)).toBe('reader')
      expect(await forge.seen(D)).toBe('manager')
    })

    it.each(['none', 'reader', 'editor', 'manager', 'inherit', '', null])(
      'IR-06: refuses the whole request that names the level %j',
      async (internalAccess) => {
        const forge = await open(connect)
        await forge.first()
        const from = [forge.calls.length, (await audits()).length]
        const grant = [{ reference: G, access: 'reader' }]
        await forge.unchanged(async () => {
          for (const audience of [
            { internalAccess },
            { internalAccess, visibility: 'private', groups: grant },
          ])
            expect(await forge.call(A, 'publish', { slug: 'other', files, audience })).toMatchObject(fixed)
          const revision = { slug, files: edited, mode: 'replace', title: 'New title' }
          expect(await forge.call(A, 'publish', { ...revision, audience: { internalAccess } })).toMatchObject(
            fixed,
          )
          for (const change of [{}, { visibility: 'public' }, { groups: grant }])
            expect(await forge.call(A, 'set_audience', { slug, internalAccess, ...change })).toMatchObject(
              fixed,
            )
          for (const visibility of ['private', 'public'])
            expect(await forge.call(A, 'set_visibility', { slug, internalAccess, visibility })).toMatchObject(
              fixed,
            )
        })
        expect(forge.calls.slice(from[0]).map(({ path }) => path)).toEqual(
          Array(8).fill('/forge-authority/v3/actor'),
        )
        expect(await outcomes(from[1])).toEqual(Array(8).fill(['denied', '3']))
      },
    )

    it('IR-06: answers identity, context and rank before the level', async () => {
      const forge = await open(connect)
      await forge.first()
      const audience = { internalAccess: 'none' }
      await forge.unchanged(async () => {
        const revision = { slug, files: edited, mode: 'replace', audience }
        expect(await forge.call(B, 'publish', revision)).toMatchObject(rankInsufficient)
        expect(await forge.call(B, 'set_audience', { slug, ...audience })).toMatchObject(rankInsufficient)
        const visibility = { slug, visibility: 'private', ...audience }
        expect(await forge.call(B, 'set_visibility', visibility)).toMatchObject(rankInsufficient)
        const elsewhere = { slug: 'other', files, context: Z, audience }
        expect(await forge.call(A, 'publish', elsewhere)).toMatchObject(
          refused('forbidden', 'context_not_allowed'),
        )
        // Someone attached without a rank learns nothing about the document.
        await forge.commit({ [B]: person('Ben', [at(C, 'none')]) })
        expect(await forge.call(B, 'set_audience', { slug, ...audience })).toMatchObject(refused('not_found'))
        await forge.commit({ [D]: person('Dee', [at(C, 'editor')]) })
        expect(await forge.call(D, 'publish', revision)).toMatchObject(rankInsufficient)
      })
    })

    it('advertises no collective level to an agent, and shows it the inherited rank instead', async () => {
      const forge = await open(connect)
      await forge.first()
      const tools = await forge.listed(D)
      expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(['publish', 'set_audience']))
      expect(JSON.stringify(tools.map(({ inputSchema }) => inputSchema))).not.toContain('internalAccess')
      // The page that explains the connection names only tools this server has.
      const page = await (await (await forge.browser(D)).request('/connect')).text()
      const named = page.match(/\b(?:whoami|(?:list|get|create|set|read|edit|delete)_[a-z_]+)\b/g) ?? []
      expect(named).toContain('list_artefacts')
      expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(named))
      const { value } = await forge.call(D, 'get_artefact', { slug })
      expect(value).toMatchObject({ sharing: { inheritedRank: 'manager' } })
      expect(JSON.stringify(value)).not.toContain('internalAccess')
    })

    // §3 of the contract, beside its nine examples.
    it('restores from trash only with the power to open to the context, unlike an earlier revision', async () => {
      const forge = await open(connect)
      await forge.first()
      expect((await forge.edit(D)).isError).toBe(false)
      await forge.commit({ [A]: person('Ada', [at(C, 'editor')]) })
      expect(await forge.call(A, 'restore_revision', { slug, revision: 1 })).toMatchObject({
        isError: false,
        value: { revision: 3 },
      })
      expect((await forge.call(A, 'delete_artefact', { slug })).isError).toBe(false)
      const deleted = await db
        .prepare('SELECT id, deleted_at FROM artefacts WHERE slug = ?')
        .bind(slug)
        .first<{ id: string; deleted_at: number }>()
      if (!deleted) throw new Error('Expected the deleted document')
      const administrator = await forge.browser(root)
      const restore = async () => {
        const { id, deleted_at } = deleted
        const fields = { action: 'restore', slug, artefactId: id, deletedAt: String(deleted_at) }
        return (await administrator.post('/admin/deleted', fields)).status
      }
      await forge.unchanged(async () => {
        expect(await restore()).toBe(403)
        await forge.commit({ [root]: person('Root', [at(C, 'manager', { create: true })], { admin: true }) })
        expect(await restore()).toBe(403)
      })
      await forge.commit({
        [root]: person('Root', [at(C, 'none', { target_internal: true })], { admin: true }),
      })
      expect(await restore()).toBe(303)
      expect(await forge.seen(B)).toBe('reader')
    })

    describe('IR-07', () => {
      const content = 'prepared'
      async function prepared() {
        const forge = await open(connect)
        const upload = { path: 'index.html', size: content.length, sha256: await sha256(content) }
        const { isError, value } = await forge.call(A, 'create_uploads', { slug, files: [upload] })
        expect([isError, value.context]).toEqual([false, C])
        const [{ uploadId, url }] = value.files
        const headers = { 'content-length': String(content.length) }
        expect((await forge.send(url, { method: 'PUT', body: content, headers })).status).toBeLessThan(300)
        const publish = () => forge.call(A, 'publish', { slug, files: [{ path: 'index.html', uploadId }] })
        return { forge, upload, publish }
      }

      it('publishes nothing once the prepared context is no longer creatable', async () => {
        const { forge, publish } = await prepared()
        await forge.commit({ [A]: person('Ada', [at(C, 'reader'), at(Z, 'editor', creating)]) })
        await forge.unchanged(async () => {
          expect(await publish()).toMatchObject(refused('forbidden', 'context_not_allowed'))
        })
      })

      // Changed on the wire, so that an application whose policy grants both powers together also takes it.
      it('publishes nothing without the power to open to the context, although creatable', async () => {
        const { forge, upload, publish } = await prepared()
        await forge.commit({ [A]: person('Ada', [at(C, 'editor', creating), at(Z, 'editor', creating)]) })
        forge.wire.distort = (body) => {
          for (const held of body.facts?.contexts ?? []) if (held.ref === C) held.target_internal = false
          return body
        }
        await forge.unchanged(async () => {
          expect(await publish()).toMatchObject(powerMissing)
          const other = { slug: 'other', context: C }
          expect(await forge.call(A, 'publish', { ...other, files })).toMatchObject(powerMissing)
          expect(await forge.call(A, 'create_uploads', { ...other, files: [upload] })).toMatchObject(
            powerMissing,
          )
        })
        forge.wire.distort = undefined
        // Both powers suffice, whatever the rank.
        await forge.commit({ [A]: person('Ada', [at(C, 'none', creating)]) })
        expect(await publish()).toMatchObject({ isError: false, value: { context: C, revision: 1 } })
      })
    })

    describe('IR-08', () => {
      const elsewhere = { [B]: person('Ben', [at(C, 'none'), at(Z, 'manager', creating)]) }

      it('gives nothing from another context', async () => {
        const forge = await open(connect)
        await forge.first()
        await forge.commit(elsewhere)
        expect(await forge.unchanged(() => forge.seen(B))).toBe('not_found')
      })

      it.each<[string, Distort]>([
        ['a timeout', () => new Promise(() => {})],
        ['a version 2 answer', (body) => ({ ...body, contract_version: '2' })],
        [
          'a context without its rank',
          (body) => {
            for (const held of body.facts.contexts) if (held.ref === C) delete held.inherited_rank
            return body
          },
        ],
      ])(
        'answers %s as an outage, on every surface',
        async (_, distort) => {
          const forge = await open(connect)
          await forge.first()
          await forge.commit(elsewhere)
          await forge.call(B, 'list_artefacts')
          forge.wire.distort = distort
          const from = [forge.calls.length, (await audits()).length]
          await forge.unchanged(async () => {
            expect(await forge.call(B, 'list_artefacts')).toMatchObject(unavailable)
            expect(await forge.call(B, 'get_artefact', { slug })).toMatchObject(unavailable)
            expect(await forge.call(B, 'publish', { slug: 'other', files, context: Z })).toMatchObject(
              unavailable,
            )
            const page = await (await forge.browser(B)).request('/artefacts', { headers: navigation })
            expect(page.status).toBe(503)
            expect(await page.text()).not.toContain(slug)
          })
          expect(forge.calls.slice(from[0]).map(({ path }) => path)).toEqual(
            Array(4).fill('/forge-authority/v3/actor'),
          )
          expect(await outcomes(from[1])).toEqual(Array(4).fill(['unavailable', '3']))
        },
        20_000,
      )
    })

    it('IR-09: an external reader inherits nothing, and a rank opens no external route', async () => {
      const forge = await open(connect)
      await forge.first()
      const east = { reference: E, access: 'reader' }
      await forge.commit({ [D]: person('Dee', [at(C, 'manager', { open_identified: true })]) })
      expect((await forge.share(D, [east])).isError).toBe(false)
      const noted = { slug, notes: { global: 'Backstage' }, expectedRevision: 1 }
      expect((await forge.call(D, 'edit_notes', noted)).isError).toBe(false)
      const inner = await forge.call(D, 'add_comment', { slug, body: 'Between us', scope: 'internal' })
      expect(inner.isError).toBe(false)
      await forge.commit({ [D]: person('Dee', [at(C, 'manager')]) })

      expect(await forge.seen(X)).toBe('reader')
      expect((await forge.call(X, 'get_artefact', { slug })).value).not.toHaveProperty('hasNotes')
      expect((await forge.call(X, 'get_notes', { slug })).isError).toBe(true)
      expect(
        (await forge.call(X, 'add_comment', { slug, body: 'From outside', scope: 'shared' })).isError,
      ).toBe(false)
      const threads = JSON.stringify((await forge.call(X, 'list_comments', { slug })).value)
      expect(threads).toContain('From outside')
      expect(threads).not.toContain('Between us')
      const granted = await stored()
      await forge.unchanged(async () => {
        expect(
          (await forge.call(X, 'add_comment', { slug, body: 'Inside', scope: 'internal' })).isError,
        ).toBe(true)
        expect(await forge.edit(X)).toMatchObject(rankInsufficient)
        expect(await forge.share(D, [east, { reference: F, access: 'reader' }])).toMatchObject(powerMissing)
        expect(await forge.call(D, 'create_share_link', { slug })).toMatchObject(powerMissing)
      })
      expect(await stored()).toEqual(granted)

      // Facts above the ceiling refuse the identity: not even the grant applies.
      const ranked = person('Xen', [at(C, 'reader')], { affiliation: 'external', groups: [E] })
      await forge.commit({ [X]: ranked })
      const from = (await audits()).length
      await forge.unchanged(async () => {
        expect(await forge.call(X, 'get_artefact', { slug })).toMatchObject(refused('forbidden'))
        expect(await forge.call(X, 'list_artefacts')).toMatchObject(refused('forbidden'))
      })
      expect(await outcomes(from)).toEqual(Array(2).fill(['denied', '3']))
    })
  })
}
