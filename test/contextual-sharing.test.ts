import { describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../src/config'
import type { ContextualProjection } from '../src/core/actor-projection'
import type { Visibility } from '../src/core/artefact-head'
import {
  createShareLink,
  deleteArtefact,
  publish,
  restoreDeletedArtefact,
  restoreRevision,
  setVisibility,
} from '../src/core/artefacts'
import {
  type DelegatedAudienceChange,
  delegatedAudience,
  setDelegatedAudience,
} from '../src/core/delegated-audience'
import type { DelegatedActor } from '../src/core/delegated-identity'
import { hashSecret } from '../src/core/index'
import { runContextualOperation } from '../src/core/operation'
import type { GroupQuery } from '../src/core/provider-client'
import { getShareLink } from '../src/core/share-management'
import { createShortLink, updateShortLink } from '../src/core/short-links'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db, grantReference } from './actor-projection-helpers'
import {
  attached,
  contextualActor,
  contextualDocument,
  type DocumentSeed,
  deletion,
} from './contextual-documents'
import {
  audited,
  boundActor,
  callerFor,
  contextual,
  decision,
  type Facts,
  instance,
  type Sent,
  scenario,
} from './contextual-operation-harness'
import {
  audits,
  mcp,
  racing,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { setupStorage } from './http'

// The routes a write opens on an existing document of contract version 2 (contextual-authority-v2 §6.3):
// the adopted examples, then every power through the real channels.
setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
type Grant = {
  group: string
  affiliation: 'internal' | 'external'
  access: 'reader' | 'editor' | 'manager'
}

// Everything a refused write could have changed, its own audit entries included.
const state = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM revisions ORDER BY rowid'),
      db.prepare('SELECT * FROM files ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
      db.prepare('SELECT * FROM share_links ORDER BY rowid'),
      db.prepare('SELECT * FROM short_links ORDER BY rowid'),
      db.prepare('SELECT * FROM members ORDER BY rowid'),
      db.prepare("SELECT * FROM audit_log WHERE action <> 'authority.lookup' ORDER BY rowid"),
    ])
  ).map(({ results }) => results)
const head = (slug: string) =>
  db
    .prepare('SELECT visibility, internal_access, current_revision, deleted_at FROM artefacts WHERE slug = ?')
    .bind(slug)
    .first()
const granted = async () => {
  const { results } = await db
    .prepare('SELECT delegated_group AS ref FROM artefact_grants ORDER BY delegated_group')
    .all<{ ref: string }>()
  return results.map(({ ref }) => ref)
}
const lastAudit = async () => {
  const { outcome, context, directory } = (await audits()).at(-1)?.detail ?? {}
  return { outcome, context, directory }
}
const activeLinks = () =>
  db.prepare('SELECT count(*) AS n FROM share_links WHERE revoked_at IS NULL').first('n')
const seedLink = async (id: string, key: string) => {
  await db
    .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
      SELECT ?1, id, ?2, 'sealed', created_by, 1 FROM artefacts WHERE id = ?3`)
    .bind(crypto.randomUUID(), await hashSecret(key), id)
    .run()
}
// `allowed`, or the reason of the refusal.
const verdict = (write: Promise<unknown>): Promise<string> =>
  write.then(
    () => 'allowed',
    (error: { extra?: { reason?: string }; code?: string }) =>
      error.extra?.reason ?? error.code ?? String(error),
  )

// The groups of a synthetic application, by reference: external, visible and active unless said otherwise.
type Group = {
  affiliation?: 'internal' | 'external'
  hidden?: boolean
  active?: boolean
  eligibleIn?: string[]
}
const unknown: Group = { hidden: true, active: false }
const described = (groups: Record<string, Group>, refs: string[], context: string) =>
  refs.map((ref) => {
    const { affiliation = 'external', hidden, active = true, eligibleIn = [a] } = groups[ref] ?? unknown
    if (hidden) return { ref, discoverable: false, active }
    const eligible = active && eligibleIn.includes(context)
    return { ref, discoverable: true, active, eligible, label: `Label ${ref}`, kind: 'team', affiliation }
  })
const describer = (groups: Record<string, Group>) =>
  ({
    describe: async (refs: string[]) => ({ outcome: 'described', groups: described(groups, refs, a) }),
  }) as unknown as GroupQuery

type Example = {
  engine: {
    before: {
      artefacts: {
        id: string
        context: string | null
        owner: { subject: string }
        visibility: Visibility
        internal_access: DocumentSeed['internalAccess']
        grants: Grant[]
        share_links: { active: boolean }[]
        deleted: boolean
      }[]
    }
    operation: {
      name: string
      actor: DelegatedActor
      input: {
        groups?: Pick<Grant, 'group' | 'access'>[]
        visibility?: Visibility
        internal_access?: DelegatedAudienceChange['internalAccess']
        share_link?: string
        presented?: { groups: { group: string }[] }
        revision?: number
      }
    }
  }
  expected: {
    outcome: string
    reason?: string
    after:
      | 'unchanged'
      | {
          grants: Grant[]
          visibility: string
          internal_access: string
          share_links: { active: boolean }[]
        }
  }
}

describe('the adopted examples of an opening, through the real writes', () => {
  const played = [
    ...['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09', 'S10', 'S11', 'S12', 'S13', 'S14'],
    ...['S15', 'S16', 'S17', 'S18', 'S19', 'S26', 'S27', 'S28', 'S29', 'S30', 'S31', 'S32', 'S33'],
  ]
  const reasons: Record<string, string> = {
    target_not_eligible: 'invalid_input',
    audience_changed: 'conflict',
  }

  it.for(played)('CTX-%s', async (name, { task }) => {
    const { wire, ...rest } = scenario(`CTX-${name}`)
    const { engine, expected } = rest as unknown as Example
    const [before] = engine.before.artefacts
    const { name: operation, actor, input } = engine.operation
    const slug = before.id
    const presented = new Set(input.presented?.groups.map(({ group }) => group))
    // A grant that S31 did not present appeared since.
    const late = name === 'S31' ? before.grants.filter(({ group }) => !presented.has(group)) : []
    const id = await contextualDocument({
      slug,
      context: before.context,
      owner: before.owner.subject,
      visibility: before.visibility,
      internalAccess: before.internal_access,
      grants: before.grants
        .filter((grant) => !late.includes(grant))
        .map(({ group, ...grant }) => ({ reference: group, ...grant })),
    })
    const key = 'synthetic-share-key-0001'
    if (before.share_links.length) await seedLink(id, key)
    if (before.deleted)
      await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(Date.now(), id).run()
    // The example restores a retained revision: a later one is current.
    const { revision = 0 } = input
    if (revision) {
      const author = await contextualActor(actor, wire[0].response.body?.facts)
      for (let head = 1; head <= revision; head++) {
        const files = [{ path: 'index.html', content: `<p>Revision ${head + 1}</p>` }]
        await publish(runtime, author, { slug, files, mode: 'merge', expectedRevision: head })
      }
    }
    let presentation: string | undefined
    if (input.groups) {
      const by = await contextualActor(actor, wire[0].response.body?.facts)
      const shown = before.grants.map(({ group, affiliation }) => [
        group,
        { affiliation, hidden: !presented.has(group) },
      ])
      presentation = (await delegatedAudience(runtime, by, describer(Object.fromEntries(shown)), slug))
        .presentation
    }
    for (const { group, access, affiliation } of late)
      await grantReference(id, group, access, affiliation, instance)

    const swap = (value: unknown, { body }: Sent) =>
      JSON.parse(JSON.stringify(value).replaceAll(wire[0].request.operation_id, body.operation_id))
    const { target, sent } = contextual((call) => {
      const exchange = wire.find(({ path }) => path === call.path)
      if (!exchange) throw new Error(`Unexpected exchange ${call.path}`)
      return { status: exchange.response.status, body: swap(exchange.response.body, call) }
    })
    const write = (by: ContextualProjection, groups: GroupQuery): Promise<unknown> => {
      switch (operation) {
        case 'artefact.create_share_link':
          return createShareLink(target, by, { slug }, id)
        case 'short_link.create':
          return createShortLink(target, by, { target: `${target.config.readOrigin}/s/${slug}/${key}/` })
        case 'artefact.restore_revision':
          return restoreRevision(target, by, slug, revision, undefined, id)
        case 'artefact.restore_trash':
          return restoreDeletedArtefact(target, by, slug, id, groups)
        default:
          return setDelegatedAudience(target, by, groups, slug, {
            groups: input.groups?.map(({ group, access }) => ({ reference: group, access })),
            visibility: input.visibility,
            shareLink: input.share_link ? true : undefined,
            internalAccess: input.internal_access,
            presentation,
          })
      }
    }
    const untouched = await state()
    const result = await verdict(
      runContextualOperation(target, operation, before.context, callerFor(actor), (run) =>
        write(run.actor, run.groups),
      ),
    )
    decision(task, scenario(`CTX-${name}`), { result, audit: await lastAudit() })

    if (expected.outcome === 'unavailable') expect(result).toMatch(/unavailable/)
    else
      expect(result).toBe(expected.reason ? (reasons[expected.reason] ?? expected.reason) : expected.outcome)
    expect(sent).toEqual(wire.map(({ path, request }, at) => ({ path, body: swap(request, sent[at]) })))
    const { context, directory } = scenario(`CTX-${name}`).expected.audit[0]
    expect(await lastAudit()).toEqual({ outcome: expected.outcome, context, directory })
    expect((await audits()).at(-1)?.detail).toMatchObject(audited(await boundActor(actor)))
    if (expected.after === 'unchanged') {
      // A restored revision moves the head and leaves the audience.
      if (operation === 'artefact.restore_revision') {
        const now = await state()
        const contents = (number: number) =>
          now[2].flatMap((file) => {
            const { revision: at, path, sha256 } = file as Record<string, unknown>
            return at === number ? [{ path, sha256 }] : []
          })
        expect(contents(revision + 2)).toEqual(contents(revision))
        expect(contents(revision + 2)).not.toEqual(contents(revision + 1))
        // The grants, share links and short links are the very same rows.
        expect(now.slice(3, 6)).toEqual(untouched.slice(3, 6))
        expect(await head(slug)).toMatchObject({
          visibility: before.visibility,
          internal_access: before.internal_access,
          current_revision: revision + 2,
        })
      } else expect(await state()).toEqual(untouched)
      return
    }
    expect(await head(slug)).toMatchObject({
      internal_access: expected.after.internal_access,
      visibility: expected.after.visibility,
      deleted_at: null,
    })
    expect(await granted()).toEqual(expected.after.grants.map(({ group }) => group).sort())
    expect(await activeLinks()).toBe(expected.after.share_links.filter(({ active }) => active).length)
  })
})

const powers = { target_internal: true, open_identified: true, open_anonymous: true }
const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
const others = { reference: 'grp-others', access: 'reader' } as const
const directory: Record<string, Group> = {
  'grp-partners': {},
  'grp-others': {},
  'grp-elsewhere': { eligibleIn: [b] },
  'grp-inside': { affiliation: 'internal' },
  'grp-hidden': { hidden: true },
  'grp-asleep': { hidden: true, active: false },
}
const files = [{ path: 'index.html', content: '<p>One</p>' }]

// One application whose facts and groups the test changes between operations.
function installed() {
  const app: { facts: Partial<Facts>; groups: typeof directory; down: boolean } = {
    facts: {},
    groups: directory,
    down: false,
  }
  const administration = { global: false, scopes: [] }
  const empty = { status: 'active', affiliation: 'internal', administration, groups: [], contexts: [] }
  const { target, sent } = contextual(({ path, body }: Sent) => {
    if (!path.endsWith('/groups')) return { body: { ...body, facts: { ...empty, ...app.facts } } }
    if (app.down) return { status: 503, body: {} }
    const groups = described(app.groups, body.describe as string[], body.context as string)
    return { body: { ...body, groups } }
  })
  const exchanges = () => sent.map(({ path }) => path.split('/').at(-1))
  return { app, sent, exchanges, target }
}
async function client() {
  const bearer = await token('user-1')
  const application = installed()
  const call = async (name: string, args: object) =>
    toolResult(await mcp(bearer, name, args, 'tools/call', application.target))
  // What the tool returned, or why it refused.
  const answer = async (name: string, args: object) => {
    const { isError, value } = await call(name, args)
    return isError ? (value.reason ?? value.error) : value
  }
  // Confirms the audience that the first refusal shows, as an agent does.
  const share = async (slug: string, change: object) => {
    const refused = await call('set_audience', { slug, ...change })
    if (refused.value.reason !== 'audience_changed') return refused
    return call('set_audience', { slug, ...change, presentation: refused.value.audience.presentation })
  }
  return { ...application, call, answer, share }
}

describe('the powers of a context, over MCP', () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'identified %s and anonymous %s each open only their own routes',
    async (identified, anonymous) => {
      const { app, answer, share, target } = await client()
      app.facts = {
        // Every power in B, administration and a scope stand in for nothing in A.
        contexts: [
          attached(a, { open_identified: identified, open_anonymous: anonymous }),
          attached(b, powers),
        ],
        administration: { global: true, scopes: [a] },
      }
      await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
      const linked = await contextualDocument({ slug: 'linked', context: a, owner: 'user-1' })
      const key = 'synthetic-share-key-0002'
      await seedLink(linked, key)
      const shareUrl = `${target.config.readOrigin}/s/linked/${key}/`
      const outside = { target: 'https://example.com/', code: 'outside' }
      expect(await answer('create_short_link', outside)).toMatchObject({ code: 'outside' })

      const reader = { internalAccess: 'reader' }
      const revision = { slug: 'doc', mode: 'merge', files, audience: reader }
      const attempts: [string, boolean, () => Promise<unknown>][] = [
        ['internal', false, () => answer('set_audience', { slug: 'doc', ...reader })],
        ['revision', false, () => answer('publish', revision)],
        ['public', anonymous, () => answer('set_visibility', { slug: 'doc', visibility: 'public' })],
        ['link', anonymous, () => answer('create_share_link', { slug: 'doc' })],
        ['short', anonymous, () => answer('create_short_link', { target: shareUrl, code: 'inside' })],
        ['retarget', anonymous, () => answer('update_short_link', { code: 'outside', target: shareUrl })],
        [
          'team',
          identified,
          async () => {
            const { isError, value } = await share('doc', { groups: [others] })
            return isError ? value.reason : value
          },
        ],
      ]
      for (const [route, allowed, attempt] of attempts) {
        const before = await state()
        const result = await attempt()
        if (allowed) {
          expect(result, route).toBeTypeOf('object')
          expect(await state(), route).not.toEqual(before)
        } else {
          expect(result, route).toBe('power_missing')
          expect(await state(), route).toEqual(before)
        }
        // The entry of a short link names the context of the document it leads to.
        expect((await lastAudit()).context, route).toBe(a)
      }
    },
    20_000,
  )

  it('lets a restricted author share internally without receiving that audience', async () => {
    const { app, answer } = await client()
    await contextualDocument({ slug: 'other', context: a, owner: 'user-9', internalAccess: 'reader' })
    app.facts = { contexts: [attached(a, { create: true, target_internal: true })] }
    expect(await answer('publish', { slug: 'mine', files, context: a })).toMatchObject({
      audience: { visibility: 'private', internalAccess: 'none' },
    })
    expect(await answer('set_audience', { slug: 'mine', internalAccess: 'reader' })).toEqual({
      visibility: 'private',
      internalAccess: 'reader',
    })
    expect(await answer('get_artefact', { slug: 'other' })).toBe('not_found')
    expect(await answer('set_visibility', { slug: 'mine', visibility: 'public' })).toBe('power_missing')
    expect(await answer('create_share_link', { slug: 'mine' })).toBe('power_missing')
    // Receiving the audience is no authority over the document, whatever the powers held.
    app.facts = { contexts: [attached(a, { ...powers, receive_internal: true })] }
    expect(await answer('set_visibility', { slug: 'other', visibility: 'public' })).toBe('forbidden')
  })

  it('refuses a replacement at an unchanged count, and a mixed write as a whole', async () => {
    const { app, share, call, sent, exchanges } = await client()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners] })
    app.facts = { contexts: [attached(a, { target_internal: true })] }
    const before = await state()
    const replace = { groups: [others], internalAccess: 'reader' }
    expect((await share('doc', replace)).value.reason).toBe('power_missing')
    expect(await state()).toEqual(before)
    // A power known to be missing is refused before the application is asked about any group.
    app.facts = { contexts: [attached(a, { open_identified: true })] }
    sent.length = 0
    for (const change of [replace, { groups: [others], visibility: 'public' }])
      expect((await call('set_audience', { slug: 'doc', ...change })).value.reason).toBe('power_missing')
    expect(exchanges()).toEqual(['actor', 'actor'])
    expect(await state()).toEqual(before)
    app.facts = { contexts: [attached(a, { open_identified: true, target_internal: true })] }
    expect((await share('doc', replace)).value).toMatchObject({ internalAccess: 'reader', groups: [others] })
    expect(await granted()).toEqual(['grp-others'])
  })

  it('keeps, reduces and revokes after every power is withdrawn', async () => {
    const { app, answer, share } = await client()
    const inside = { reference: 'grp-inside', affiliation: 'internal', access: 'editor' } as const
    const elsewhere = { ...partners, reference: 'grp-elsewhere' }
    const id = await contextualDocument({
      slug: 'doc',
      context: a,
      owner: 'user-1',
      visibility: 'public',
      internalAccess: 'editor',
      grants: [partners, inside, elsewhere],
    })
    await seedLink(id, 'synthetic-share-key-0003')
    app.facts = { contexts: [attached(a)] }
    const groups = [partners, inside, elsewhere].map(({ reference, access }) => ({ reference, access }))
    const same = { groups, visibility: 'public', internalAccess: 'editor' }
    expect((await share('doc', same)).isError).toBe(false)
    const revision = { slug: 'doc', mode: 'merge', files, audience: { internalAccess: 'editor' } }
    expect(await answer('publish', revision)).toMatchObject({ revision: 2 })
    expect(await answer('restore_revision', { slug: 'doc', revision: 1 })).toEqual({ revision: 3 })
    expect(await head('doc')).toMatchObject({ visibility: 'public', internal_access: 'editor' })
    const less = { groups: [{ reference: 'grp-inside', access: 'reader' }], internalAccess: 'reader' }
    expect((await share('doc', less)).value.groups).toMatchObject(less.groups)
    const { shareLinks } = await answer('list_share_links', { slug: 'doc' })
    expect(await answer('revoke_share_link', { id: shareLinks[0].id })).toEqual({})
    expect(await answer('set_visibility', { slug: 'doc', visibility: 'private' })).toEqual({
      visibility: 'private',
    })
    // What was reduced is a new route again.
    expect(await answer('set_visibility', { slug: 'doc', visibility: 'public' })).toBe('power_missing')
    expect((await share('doc', { groups: [others] })).value.reason).toBe('power_missing')
  })

  it('shows a Manager the audience to confirm, and nothing about a refused or hidden target', async () => {
    const { app, call, share, exchanges } = await client()
    const hidden = { ...partners, reference: 'grp-hidden' }
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1', grants: [partners, hidden] })
    app.facts = { contexts: [attached(a, powers)] }
    const before = await state()
    const first = await call('set_audience', { slug: 'doc', groups: [others] })
    expect(first.value).toEqual({
      error: 'conflict',
      message: expect.any(String),
      reason: 'audience_changed',
      audience: {
        internalAccess: 'none',
        groups: [expect.objectContaining({ reference: 'grp-partners' })],
        hiddenGroups: { active: 1, inactive: 0 },
        presentation: expect.any(String),
      },
    })
    expect(exchanges()).toEqual(['actor', 'groups'])
    const answers = new Set<string>()
    for (const reference of ['grp-elsewhere', 'grp-hidden', 'grp-asleep', 'grp-unknown']) {
      const groups = ['grp-partners', reference].map((ref) => ({ reference: ref, access: 'reader' }))
      answers.add(JSON.stringify((await share('doc', { groups })).value))
    }
    expect(answers.size).toBe(1)
    expect([...answers][0]).not.toMatch(/grp-|hidden/)
    expect(JSON.parse([...answers][0])).toMatchObject({ reason: 'target_not_eligible' })
    app.down = true
    const unavailable = (await call('set_audience', { slug: 'doc', groups: [others] })).value
    expect(unavailable).toMatchObject({ error: 'unavailable', retryable: true })
    expect(unavailable).not.toHaveProperty('audience')
    expect(await state()).toEqual(before)
    // Without a group in the change, none is described or confirmed.
    expect((await call('set_audience', { slug: 'doc', internalAccess: 'reader' })).value).toEqual({
      visibility: 'private',
      internalAccess: 'reader',
    })
    app.down = false
    const cleared = (await share('doc', { removeHiddenGroups: true })).value
    expect(cleared.hiddenGroups).toEqual({ active: 0, inactive: 0 })
    expect(await granted()).toEqual(['grp-partners'])
  })

  it('publishes a revision with a higher internal access, or nothing at all', async () => {
    const { app, answer } = await client()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [attached(a, { open_identified: true, open_anonymous: true })] }
    const revise = (audience: object) => answer('publish', { slug: 'doc', mode: 'merge', files, audience })
    const before = await state()
    const stored = (await runtime.env.BLOBS.list()).objects.length
    expect(await revise({ internalAccess: 'reader' })).toBe('power_missing')
    for (const audience of [
      { groups: [others] },
      { visibility: 'public' },
      { internalAccess: 'none', groups: [] },
    ])
      expect(await revise(audience)).toBe('invalid_input')
    expect(await state()).toEqual(before)
    expect((await runtime.env.BLOBS.list()).objects).toHaveLength(stored)
    app.facts = { contexts: [attached(a, { target_internal: true })] }
    expect(await revise({ internalAccess: 'reader' })).toMatchObject({ revision: 2, context: a })
    expect(await head('doc')).toMatchObject({ internal_access: 'reader', current_revision: 2 })
  })

  it('decides on the facts of the write, not on those of the confirmation', async () => {
    const { app, call } = await client()
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    app.facts = { contexts: [attached(a, powers)] }
    const change = { slug: 'doc', groups: [others] }
    const { presentation } = (await call('set_audience', change)).value.audience
    const before = await state()
    const confirm = async () => (await call('set_audience', { ...change, presentation })).value
    app.facts = { contexts: [attached(a), attached(b, powers)] }
    expect((await confirm()).reason).toBe('power_missing')
    app.facts = { contexts: [attached(a, powers)] }
    app.groups = { ...directory, 'grp-others': { eligibleIn: [b] } }
    expect((await confirm()).error).toBe('invalid_input')
    app.facts = { contexts: [attached(b, powers)] }
    expect((await confirm()).error).toBe('not_found')
    expect(await state()).toEqual(before)
  })
})

describe('identities and races', () => {
  const every = { contexts: [attached(a, powers)] }

  it('never lets a service open a route, not even to an internal group', async () => {
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-9', internalAccess: 'manager' })
    const facts = { contexts: [attached(a, { receive_internal: true })] }
    const robot = await contextualActor({ kind: 'service', subject: 'svc-1' }, facts)
    const groups = [{ reference: 'grp-inside', access: 'reader' as const }]
    const before = await state()
    for (const opening of [
      () => setDelegatedAudience(runtime, robot, null, 'doc', { groups }),
      () => setVisibility(runtime, robot, 'doc', 'public'),
      () => createShareLink(runtime, robot, { slug: 'doc' }),
    ])
      expect(await verdict(opening())).toBe('ceiling_route')
    expect(await state()).toEqual(before)
    await setDelegatedAudience(runtime, robot, null, 'doc', { internalAccess: 'none' })
    expect(await head('doc')).toMatchObject({ internal_access: 'none' })
  })

  it('never tells a service whether a hidden group holds a grant', async () => {
    const hidden = { ...partners, reference: 'grp-hidden' }
    const seed = { context: a, owner: 'user-9', internalAccess: 'manager', grants: [hidden] } as const
    await contextualDocument({ slug: 'doc', ...seed, grants: [...seed.grants] })
    const facts = { contexts: [attached(a, { receive_internal: true })] }
    const robot = await contextualActor({ kind: 'service', subject: 'svc-1' }, facts)
    const before = await state()
    for (const reference of ['grp-hidden', 'grp-unknown', 'grp-others']) {
      const change = { groups: [{ reference, access: 'reader' as const }] }
      const write = setDelegatedAudience(runtime, robot, describer(directory), 'doc', change)
      expect(await verdict(write), reference).toBe('ceiling_route')
    }
    expect(await state()).toEqual(before)
  })

  it('shows no audience to someone who stops being a Manager during the description', async () => {
    const seed = { slug: 'doc', context: a, owner: 'user-9', grants: [partners] }
    await contextualDocument({ ...seed, internalAccess: 'manager' })
    const by = await contextualActor('user-1', { contexts: [attached(a, { receive_internal: true })] })
    const { describe: answer } = describer(directory)
    const slow = {
      describe: async (refs: string[]) => {
        await db.prepare("UPDATE artefacts SET internal_access = 'none'").run()
        return answer(refs)
      },
    } as unknown as GroupQuery
    const write = setDelegatedAudience(runtime, by, slow, 'doc', { groups: [] })
    await expect(write).rejects.toMatchObject({ code: 'not_found' })
  })

  it('writes neither the group nor the link when the document has every link it may have', async () => {
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const by = await contextualActor('user-1', every)
    const groups = describer(directory)
    const { presentation } = await delegatedAudience(runtime, by, groups, 'doc')
    for (let link = 0; link < 100; link++) await seedLink(id, `synthetic-share-key-1${link}`)
    const before = await state()
    const change = { groups: [others], shareLink: true as const, presentation }
    await expect(setDelegatedAudience(runtime, by, groups, 'doc', change)).rejects.toMatchObject({
      code: 'too_large',
    })
    expect(await state()).toEqual(before)
  })

  it('retrieves an existing link without any power', async () => {
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const by = await contextualActor('user-1', every)
    const { id, url } = await createShareLink(runtime, by, { slug: 'doc' })
    const without = await contextualActor('user-1', { contexts: [attached(a)] })
    expect(await getShareLink(runtime, without, id)).toEqual({ url })
  })

  it('updates only the short link that the code named on arrival', async () => {
    const { app, call } = await client()
    app.facts = every
    const key = 'synthetic-share-key-0006'
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    await seedLink(id, key)
    await call('create_short_link', { target: 'https://example.com/old', code: 'promo' })
    // Another request frees the code and takes it again as soon as the new target is looked at.
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    let replaced = false
    const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
      if (!replaced && new TextDecoder().decode(data as BufferSource) === key) {
        replaced = true
        await db.prepare("UPDATE short_links SET id = 'later', target_url = 'https://example.com/new'").run()
      }
      return digest(algorithm, data)
    })
    try {
      const target = `${runtime.config.readOrigin}/s/doc/${key}/`
      expect((await call('update_short_link', { code: 'promo', target })).isError).toBe(true)
    } finally {
      spy.mockRestore()
    }
    expect(replaced).toBe(true)
    expect(await db.prepare('SELECT target_url FROM short_links').first('target_url')).toBe(
      'https://example.com/new',
    )
  })

  it('gives an agent the powers of its person, and no more', async () => {
    await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const agent = callerAgent('user-1')
    const by = await contextualActor(agent, every)
    await setVisibility(runtime, by, 'doc', 'public')
    await setVisibility(runtime, by, 'doc', 'private')
    const without = await contextualActor(agent, { contexts: [attached(a)] })
    expect(await verdict(setVisibility(runtime, without, 'doc', 'public'))).toBe('power_missing')
  })

  it('judges the live document when another write lands first', async () => {
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const by = await contextualActor('user-1', { contexts: [attached(a)] })
    const set = (visibility: Visibility, internal: string) =>
      db
        .prepare('UPDATE artefacts SET visibility = ?, internal_access = ? WHERE id = ?')
        .bind(visibility, internal, id)
        .run()
    // Open when it was read, closed at the write: keeping what was read would open it again.
    const raised = {
      slug: 'doc',
      mode: 'merge' as const,
      files,
      audience: { internalAccess: 'editor' as const },
    }
    for (const write of [
      (target: Runtime) => setVisibility(target, by, 'doc', 'public'),
      (target: Runtime) => setDelegatedAudience(target, by, null, 'doc', { visibility: 'public' }),
      (target: Runtime) => publish(target, by, raised),
    ]) {
      await set('public', 'editor')
      expect(await verdict(write(racing(() => set('private', 'none'))))).not.toBe('allowed')
      expect(await head('doc')).toMatchObject({
        visibility: 'private',
        internal_access: 'none',
        current_revision: 1,
      })
    }
  })

  it('takes a short link moved to another share link for a new route', async () => {
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const [first, second] = ['synthetic-share-key-0004', 'synthetic-share-key-0005']
    for (const key of [first, second]) await seedLink(id, key)
    const url = (key: string) => `${runtime.config.readOrigin}/s/doc/${key}/`
    const by = await contextualActor('user-1', every)
    await createShortLink(runtime, by, { code: 'moving', target: url(first) })
    const without = await contextualActor('user-1', { contexts: [attached(a), attached(b, powers)] })
    const move = (actor: ContextualProjection, target: string) =>
      verdict(updateShortLink(runtime, actor, { code: 'moving', target }))
    expect(await move(without, url(second))).toBe('power_missing')
    expect(await move(without, url(first))).toBe('allowed')
    expect(await move(without, 'https://example.com/')).toBe('allowed')
    expect(await move(without, url(first))).toBe('power_missing')
    expect(await move(by, url(first))).toBe('allowed')
  })
})

describe('Manage', () => {
  const post = (fields: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(fields) })

  it('applies a submitted form with the same decision, and says that a refusal is one', async () => {
    const session = await signedIn('member-1', 'user-1')
    const { app, target, sent, exchanges } = installed()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const submit = async (fields: Record<string, string>) =>
      (await visit(session, '/artefacts/doc', post({ artefactId: id, ...fields }), target)).status
    const access = { action: 'access', presentation: 'none', visibility: '', internalAccess: '' }
    const link = { action: 'create-share', label: '', key: '' }
    app.facts = { contexts: [attached(a), attached(b, powers)] }
    const before = await state()
    for (const fields of [link, { ...access, visibility: 'public' }, { ...access, internalAccess: 'reader' }])
      expect(await submit(fields)).toBe(403)
    expect(await state()).toEqual(before)

    app.facts = { contexts: [attached(a, powers)] }
    const added = { ...access, [grantField]: grantValue('grp-others', 'reader') }
    sent.length = 0
    // A stale confirmation changes nothing and shows the current audience; the current one adds the group.
    expect(await submit(added)).toBe(409)
    expect(await granted()).toEqual([])
    const by = await contextualActor('user-1', app.facts)
    const { presentation } = await delegatedAudience(target, by, describer(directory), 'doc')
    expect(await submit({ ...added, presentation, internalAccess: 'reader' })).toBe(303)
    expect(await granted()).toEqual(['grp-others'])
    expect(exchanges()).toEqual(['actor', 'groups', 'actor', 'groups'])
    expect(await submit(link)).toBe(303)
    expect(await submit({ ...access, visibility: 'public' })).toBe(303)
    expect(await head('doc')).toMatchObject({ visibility: 'public', internal_access: 'reader' })
    expect(await activeLinks()).toBe(1)
  })

  it('creates a share link and changes groups in one submission, or neither', async () => {
    const session = await signedIn('member-1', 'user-1')
    const { app, target, exchanges, sent } = installed()
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-1' })
    const by = await contextualActor('user-1', { contexts: [attached(a)] })
    const { presentation } = await delegatedAudience(target, by, describer(directory), 'doc')
    const form = (more: Record<string, string> = {}) =>
      post({
        action: 'access',
        artefactId: id,
        presentation,
        visibility: '',
        internalAccess: '',
        shareLink: 'create',
        [grantField]: grantValue('grp-others', 'reader'),
        ...more,
      })
    const submit = (more?: Record<string, string>) => visit(session, '/artefacts/doc', form(more), target)
    const before = await state()
    const refused: [object, Record<string, string>, number, string[]][] = [
      [{}, {}, 403, ['actor']],
      [{ open_identified: true }, {}, 403, ['actor']],
      [{ open_anonymous: true }, {}, 403, ['actor', 'groups']],
      [powers, { [grantField]: grantValue('grp-elsewhere', 'reader') }, 400, ['actor', 'groups']],
      [powers, { presentation: 'none' }, 409, ['actor', 'groups']],
    ]
    for (const [held, more, status, calls] of refused) {
      app.facts = { contexts: [attached(a, held), attached(b, powers)] }
      sent.length = 0
      const audited = (await audits()).length
      expect((await submit(more)).status, JSON.stringify([held, more])).toBe(status)
      expect(exchanges()).toEqual(calls)
      expect(await audits()).toHaveLength(audited + 1)
      expect(await state()).toEqual(before)
    }
    app.facts = { contexts: [attached(a, powers)] }
    sent.length = 0
    const saved = await submit()
    expect(saved.status).toBe(303)
    expect(exchanges()).toEqual(['actor', 'groups'])
    expect(await head('doc')).toMatchObject({ visibility: 'private', internal_access: 'none' })
    expect([await granted(), await activeLinks()]).toEqual([['grp-others'], 1])
    // The page that follows gives the URL once, as after a link created alone.
    const shown = await visit(session, saved.headers.get('location') ?? '', {}, target)
    expect(await shown.text()).toContain(`${target.config.readOrigin}/s/doc/`)
    // Contract version 1 has no such form.
    expect(
      (
        await visit(session, '/artefacts/doc', {
          ...form(),
          headers: { origin: runtime.config.manageOrigin },
        })
      ).status,
    ).toBe(400)
    expect(await activeLinks()).toBe(1)
  })

  it('restores from trash only with the power of every route it brings back', async () => {
    const session = await signedIn('member-1', 'user-1')
    const { app, target, sent } = installed()
    const administration = { global: true, scopes: [a] }
    const admin = await contextualActor('user-1', { administration })
    const trash = async (seed: Partial<DocumentSeed>, link = false) => {
      const slug = `doc-${crypto.randomUUID().slice(0, 8)}`
      const id = await contextualDocument({ slug, context: a, owner: 'user-9', ...seed })
      if (link) await seedLink(id, crypto.randomUUID())
      await deleteArtefact(runtime, admin, slug, id)
      return async (held: object) => {
        app.facts = { contexts: [attached(a, held), attached(b, powers)], administration }
        const form = post({ action: 'restore', slug, artefactId: id, deletedAt: String(await deletion(id)) })
        const response = await visit(session, '/admin/deleted', form, target)
        expect(await response.text()).not.toMatch(/grp-/)
        return [response.status, (await head(slug))?.deleted_at === null]
      }
    }
    const routes: [Partial<DocumentSeed>, boolean, keyof typeof powers][] = [
      [{ internalAccess: 'reader' }, false, 'target_internal'],
      [{ visibility: 'public' }, false, 'open_anonymous'],
      [{}, true, 'open_anonymous'],
      [{ grants: [partners] }, false, 'open_identified'],
      [{ grants: [{ ...partners, reference: 'grp-hidden' }] }, false, 'open_identified'],
    ]
    for (const [seed, link, power] of routes) {
      const restore = await trash(seed, link)
      const before = await state()
      expect(await restore({ ...powers, [power]: false }), power).toEqual([403, false])
      expect(await state()).toEqual(before)
      expect(await restore({ [power]: true }), power).toEqual([303, true])
    }
    // Neither an inactive external group nor an internal one needs a power; only the first is described.
    const asleep = await trash({ grants: [{ ...partners, reference: 'grp-asleep' }] })
    expect(await asleep({})).toEqual([303, true])
    const team = { reference: 'grp-inside', affiliation: 'internal', access: 'manager' } as const
    const inside = await trash({ grants: [team] })
    sent.length = 0
    expect(await inside({})).toEqual([303, true])
    expect(sent).toHaveLength(1)
    // Without an answer about its groups, nothing is restored.
    const unanswered = await trash({ grants: [partners] })
    app.down = true
    expect(await unanswered(powers)).toEqual([503, false])
    // A document without a context opens nothing for anyone.
    const unbound = await trash({ context: null, internalAccess: 'reader', grants: [partners] })
    expect(await unbound(powers)).toEqual([403, false])
  }, 20_000)
})

function callerAgent(subject: string): DelegatedActor {
  const { actor } = scenario('CTX-A02').wire[0].request
  return actor.kind === 'agent' ? { ...actor, represents: { ...actor.represents, subject } } : actor
}
