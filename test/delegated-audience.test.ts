import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuration } from '../src/config'
import { actorQuery, describedGroups } from '../src/core/actor-confirmation'
import { type DelegatedProjection, projectDelegatedActor } from '../src/core/actor-projection'
import { ArtefactError } from '../src/core/artefact-error'
import {
  type DelegatedAudienceChange,
  delegatedAudience,
  type GroupDescriber,
  GroupDescriptionError,
  setDelegatedAudience,
} from '../src/core/delegated-audience'
import type { BoundActor } from '../src/core/delegated-identity'
import type { Affiliation } from '../src/core/index'
import {
  artefact,
  bound,
  confirmation,
  db,
  delegated,
  grantLocal,
  grantReference,
  localGroup,
  rank,
  seedFounder,
} from './actor-projection-helpers'
import { configuredEnv, setupStorage } from './http'

setupStorage()

const environment = configuredEnv()
const config = configuration(environment)
if (!config) throw new Error('Expected configuration')
const runtime = { env: { ...environment, DB: db }, config }

// A synthetic application directory: an entry with a label is discoverable by the actor, one without
// is hidden; an unknown or deleted reference is hidden and inactive, as the provider reports it.
type Entry = { label?: string; active?: boolean; affiliation?: Affiliation }
function application(directory: Record<string, Entry>, during?: () => Promise<unknown>) {
  const calls: string[][] = []
  const describer: GroupDescriber = {
    async describe(refs) {
      calls.push([...refs])
      await during?.()
      return {
        outcome: 'described',
        groups: refs.map((ref) => {
          const entry = directory[ref]
          if (!entry) return { ref, discoverable: false, active: false }
          const active = entry.active ?? true
          return entry.label
            ? {
                ref,
                discoverable: true,
                active,
                label: entry.label,
                kind: 'team',
                affiliation: entry.affiliation ?? 'internal',
              }
            : { ref, discoverable: false, active }
        }),
      }
    },
  }
  return { calls, describer }
}

const team: Record<string, Entry> = {
  'grp-team': { label: 'Team label' },
  'grp-design': { label: 'Design label' },
  'grp-guests': { label: 'Guest label', affiliation: 'external' },
  'grp-archived': { label: 'Archived label', active: false },
  'grp-board': {},
  'grp-old': { active: false },
}
const hiddenRefs = ['grp-board', 'grp-old', 'grp-gone']
const labels = /Team label|Design label|Guest label|Archived label|Board label/

// A non-admin Manager through a visible team grant, and a document with two hidden grants (one active,
// one inactive), one unknown (deleted) reference, a visible grant and a share link.
async function setup() {
  await seedFounder()
  const manager = await delegated('user-manager', { groups: ['grp-team'] })
  const id = await artefact({ slug: 'doc', internal: 'reader' })
  await grantReference(id, 'grp-team', 'manager')
  await grantReference(id, 'grp-design', 'reader')
  await grantReference(id, 'grp-board', 'editor')
  await grantReference(id, 'grp-old', 'reader', 'external')
  await grantReference(id, 'grp-gone', 'reader')
  await db
    .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
      VALUES ('link-1', ?, 'hash', 'sealed', 'founder', 1)`)
    .bind(id)
    .run()
  return { manager, id }
}

const grantRows = (id: string) =>
  db
    .prepare(`SELECT group_id, delegated_instance, delegated_group, delegated_affiliation, access, granted_by,
      granted_at FROM artefact_grants WHERE artefact_id = ? ORDER BY coalesce(group_id, ''), delegated_group`)
    .bind(id)
    .all<{ group_id: string | null; delegated_group: string | null; access: string }>()
    .then(({ results }) => results)
const references = async (id: string) =>
  (await grantRows(id)).flatMap(({ delegated_group }) => (delegated_group ? [delegated_group] : []))
const documentRow = (id: string) =>
  db.prepare('SELECT visibility, internal_access, updated_at FROM artefacts WHERE id = ?').bind(id).first()
const links = () =>
  db
    .prepare('SELECT id, revoked_at FROM share_links')
    .all()
    .then(({ results }) => results)
const audits = () =>
  db
    .prepare("SELECT action, detail_json FROM audit_log WHERE action LIKE 'artefact.%' ORDER BY at, action")
    .all<{ action: string; detail_json: string }>()
    .then(({ results }) => results)

// Every stored row of every table, to prove no label reaches storage.
async function storage() {
  const { results: tables } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'",
    )
    .all<{ name: string }>()
  const rows = await db.batch(tables.map(({ name }) => db.prepare('SELECT * FROM "'.concat(name, '"'))))
  return JSON.stringify(rows.map(({ results }) => results))
}

function refusal(write: Promise<unknown>) {
  return write.then(
    () => {
      throw new Error('Expected a refusal')
    },
    (error: unknown) => error,
  )
}

// A refused change leaves every grant, the audience, links and the audit log as they were.
async function refusedWithoutWrite(id: string, write: () => Promise<unknown>) {
  const state = () => Promise.all([grantRows(id), documentRow(id), links(), audits()])
  const before = await state()
  const error = await refusal(write())
  expect(await state()).toEqual(before)
  return error
}

// A grant change is decided on a fresh presentation of the same directory, unless the test passes one.
async function change(actor: DelegatedProjection, input: DelegatedAudienceChange, directory = team) {
  const decided = input.groups !== undefined || input.removeHidden
  const presentation =
    decided && !('presentation' in input)
      ? (await present(actor, 'doc', directory)).presentation
      : input.presentation
  return setDelegatedAudience(runtime, actor, application(directory).describer, 'doc', {
    ...input,
    presentation,
  })
}
const present = async (actor: DelegatedProjection, slug = 'doc', directory = team) =>
  delegatedAudience(runtime, actor, application(directory).describer, slug)

describe('presenting a delegated audience', () => {
  it('shows visible grants with this operation’s labels and hidden grants only as counts', async () => {
    const { manager, id } = await setup()
    const { calls, describer } = application(team)
    const view = await delegatedAudience(runtime, manager, describer, 'doc', id)
    expect(calls).toHaveLength(1)
    expect(view).toMatchObject({
      visibility: 'private',
      internalAccess: 'reader',
      preset: 'groups',
      groups: [
        {
          reference: 'grp-design',
          label: 'Design label',
          kind: 'team',
          affiliation: 'internal',
          active: true,
          access: 'reader',
        },
        {
          reference: 'grp-team',
          label: 'Team label',
          kind: 'team',
          affiliation: 'internal',
          active: true,
          access: 'manager',
        },
      ],
      hidden: { active: 1, inactive: 2 },
    })
    expect(view.presentation).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const shown = JSON.stringify(view)
    for (const secret of [...hiddenRefs, 'editor', 'external']) expect(shown).not.toContain(secret)
    expect(await storage()).not.toMatch(labels)
  })

  it('never presents a document as private when only hidden grants remain', async () => {
    await seedFounder()
    const admin = await delegated('user-admin', { administration: { global: true, scopes: [] } })
    await artefact({ slug: 'doc' })
    await grantReference(await artefact({ slug: 'other' }), 'grp-board', 'reader')
    const { calls, describer } = application({})
    const empty = await delegatedAudience(runtime, admin, describer, 'doc')
    expect(empty).toMatchObject({ preset: 'private', groups: [], hidden: { active: 0, inactive: 0 } })
    expect(calls).toEqual([])
    expect(await present(admin, 'other')).toMatchObject({
      preset: 'groups',
      groups: [],
      hidden: { active: 1, inactive: 0 },
    })
  })

  it('refuses an unavailable or mismatched description and a non-Manager', async () => {
    const { manager } = await setup()
    const answers = [
      ['unavailable', { outcome: 'unavailable' }],
      ['identity_mismatch', { outcome: 'refused', reason: 'identity_mismatch' }],
    ] as const
    for (const [outcome, answer] of answers) {
      const error = await refusal(
        delegatedAudience(runtime, manager, { describe: async () => answer }, 'doc'),
      )
      expect(error).toBeInstanceOf(GroupDescriptionError)
      expect(error).toMatchObject({ outcome })
    }
    const reader = await delegated('user-reader', { groups: ['grp-design'] })
    await expect(present(reader)).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('changing a delegated audience', () => {
  it('replaces the visible subset and keeps every hidden grant exactly as stored', async () => {
    const { manager, id } = await setup()
    const hidden = async () =>
      (await grantRows(id)).filter(({ delegated_group }) => hiddenRefs.includes(delegated_group ?? ''))
    const hiddenBefore = await hidden()
    const view = await change(manager, {
      groups: [
        { reference: 'grp-team', access: 'manager' },
        { reference: 'grp-guests', access: 'reader' },
      ],
    })
    expect(view.groups.map(({ reference, access, affiliation }) => [reference, access, affiliation])).toEqual(
      [
        ['grp-guests', 'reader', 'external'],
        ['grp-team', 'manager', 'internal'],
      ],
    )
    expect(view.hidden).toEqual({ active: 1, inactive: 2 })
    expect(await hidden()).toEqual(hiddenBefore)
    expect(await references(id)).not.toContain('grp-design')
    expect(await documentRow(id)).toMatchObject({ visibility: 'private', internal_access: 'reader' })
    expect(await links()).toEqual([{ id: 'link-1', revoked_at: null }])

    const [audit] = await audits()
    expect(JSON.parse(audit.detail_json)).toEqual({
      before: {
        internalAccess: 'reader',
        groups: [
          { reference: 'grp-design', access: 'reader' },
          { reference: 'grp-team', access: 'manager' },
        ],
        hiddenGroups: 3,
      },
      after: {
        internalAccess: 'reader',
        groups: [
          { reference: 'grp-guests', access: 'reader' },
          { reference: 'grp-team', access: 'manager' },
        ],
        hiddenGroups: 3,
      },
    })
    expect(await storage()).not.toMatch(labels)
  })

  it('refuses a hidden addition, a hidden role change and new rights for an archived or external group', async () => {
    const { manager, id } = await setup()
    const keep = { reference: 'grp-team', access: 'manager' } as const
    for (const extra of [
      { reference: 'grp-secret', access: 'reader' },
      { reference: 'grp-board', access: 'editor' },
      { reference: 'grp-board', access: 'manager' },
      { reference: 'grp-archived', access: 'reader' },
      { reference: 'grp-guests', access: 'editor' },
    ] as const) {
      const error = await refusedWithoutWrite(id, () => change(manager, { groups: [keep, extra] }))
      expect(error).toMatchObject({ code: 'invalid_input' })
      for (const secret of hiddenRefs) expect(String(error)).not.toContain(secret)
    }
  })

  it('keeps an archived visible grant at its role and confers nothing until its group is active', async () => {
    const { manager, id } = await setup()
    await grantReference(id, 'grp-archived', 'editor')
    const keep = { reference: 'grp-team', access: 'manager' } as const
    await change(manager, { groups: [keep, { reference: 'grp-archived', access: 'editor' }] })
    expect(
      (await grantRows(id)).find(({ delegated_group }) => delegated_group === 'grp-archived'),
    ).toMatchObject({
      access: 'editor',
    })
    const error = await refusedWithoutWrite(id, () =>
      change(manager, { groups: [keep, { reference: 'grp-archived', access: 'manager' }] }),
    )
    expect(error).toMatchObject({ code: 'invalid_input' })
    // Rights follow the current facts only: the provider lists the group again once it is active.
    expect(await rank(await delegated('user-archived'), id)).toBe(1)
    expect(await rank(await delegated('user-back', { groups: ['grp-archived'] }), id)).toBe(2)
    // A recreated group has a new reference and inherits nothing from the deleted one's grant.
    const recreated = await delegated('user-new', { groups: ['grp-gone-2'], affiliation: 'external' })
    expect(await rank(recreated, id)).toBe(0)
  })

  it('removes all hidden grants only with the confirmation presented to this actor for this document', async () => {
    const { manager, id } = await setup()
    const other = await artefact({ slug: 'other', internal: 'manager' })
    await grantReference(other, 'grp-board', 'editor')
    const foreign = (await present(manager, 'other')).presentation
    const colleague = await delegated('user-colleague', { groups: ['grp-team'] })
    const theirs = (await present(colleague)).presentation
    // An agent of the same person shares its attribution reference but is another acting identity.
    const agentBound: BoundActor = {
      instance: 'forge-example',
      actor: { kind: 'agent', subject: 'agent-1', represents: { kind: 'human', subject: 'user-manager' } },
    }
    const agent = await projectDelegatedActor(
      db,
      agentBound,
      confirmation(agentBound, { groups: ['grp-team'] }),
    )
    if (!agent) throw new Error('Expected a projected agent')
    expect(agent.id).toBe(manager.id)
    const mine = (await present(manager)).presentation
    for (const token of [foreign, theirs, 'x'.repeat(43), 'grp-board', '', undefined]) {
      const error = await refusedWithoutWrite(id, () =>
        change(manager, { removeHidden: true, presentation: token }),
      )
      expect(error).toMatchObject({ code: 'conflict' })
    }
    const error = await refusedWithoutWrite(id, () =>
      change(agent, { removeHidden: true, presentation: mine }),
    )
    expect(error).toMatchObject({ code: 'conflict' })
    const view = await change(manager, { removeHidden: true, presentation: mine })
    expect(view).toMatchObject({ hidden: { active: 0, inactive: 0 } })
    expect(await references(id)).toEqual(['grp-design', 'grp-team'])
    expect(await grantRows(other)).toHaveLength(1)
    const audit = (await audits()).at(-1)?.detail_json ?? ''
    expect(JSON.parse(audit)).toMatchObject({ before: { hiddenGroups: 3 }, after: { hiddenGroups: 0 } })
    for (const secret of hiddenRefs) expect(audit).not.toContain(secret)
  })

  it.each([
    ['a hidden grant is added', (id: string) => grantReference(id, 'grp-new', 'reader'), team],
    ['a hidden grant is replaced', (id: string) => grantReference(id, 'grp-board', 'manager'), team],
    ['a hidden group becomes visible', async () => {}, { ...team, 'grp-board': { label: 'Board label' } }],
    ['a visible group becomes hidden', async () => {}, { ...team, 'grp-design': {} }],
  ])('refuses a stale confirmation when %s', async (_, drift, directory) => {
    const { manager, id } = await setup()
    const { presentation } = await present(manager)
    await drift(id)
    const error = await refusedWithoutWrite(id, () =>
      change(manager, { removeHidden: true, presentation }, directory),
    )
    expect(error).toMatchObject({ code: 'conflict' })
  })

  it.each([
    ['became hidden', { ...team, 'grp-design': {} }],
    ['became visible', { ...team, 'grp-board': { label: 'Board label' } }],
  ])('refuses a visible edit shown before a group %s', async (_, directory) => {
    const { manager, id } = await setup()
    const { presentation } = await present(manager)
    const groups = [
      { reference: 'grp-team', access: 'manager' },
      { reference: 'grp-design', access: 'reader' },
    ] as const
    // The form showed grp-board as hidden: omitting it from the visible list must not remove it.
    const error = await refusedWithoutWrite(id, () =>
      change(manager, { groups: [...groups], presentation }, directory),
    )
    expect(error).toMatchObject({ code: 'conflict' })
    // Decided on what it now shows, a hidden group still cannot be kept by name.
    const named = await refusedWithoutWrite(id, () =>
      change(manager, { groups: [...groups] }, { ...team, 'grp-design': {} }),
    )
    expect(named).toMatchObject({ code: 'invalid_input' })
  })

  it('writes nothing, not even the actor reference, when the artefact is purged during the description', async () => {
    await seedFounder()
    const id = await artefact({ slug: 'doc' })
    await grantReference(id, 'grp-team', 'reader')
    const first = bound('user-first')
    const actor = await projectDelegatedActor(
      db,
      first,
      confirmation(first, { administration: { global: true, scopes: [] } }),
    )
    if (!actor) throw new Error('Expected a projected actor')
    const purge = application(team, () => db.prepare('DELETE FROM artefacts WHERE id = ?').bind(id).run())
    const error = await refusal(
      setDelegatedAudience(runtime, actor, purge.describer, 'doc', {
        visibility: 'public',
        internalAccess: 'editor',
      }),
    )
    expect(error).toMatchObject({ code: 'not_found' })
    expect(await db.prepare('SELECT count(*) AS n FROM members WHERE id = ?').bind(actor.id).first('n')).toBe(
      0,
    )
    expect(await audits()).toEqual([])
  })

  it('refuses a write when the provider omits a descriptor', async () => {
    const { manager, id } = await setup()
    const { presentation } = await present(manager)
    const query = actorQuery(bound('user-manager'))
    const partial: GroupDescriber = {
      describe: async (refs) =>
        describedGroups(query, refs, {
          status: 200,
          body: {
            ...query,
            groups: refs.slice(1).map((ref) => ({ ref, discoverable: false, active: true })),
          },
        }),
    }
    const error = await refusedWithoutWrite(id, () =>
      setDelegatedAudience(runtime, manager, partial, 'doc', {
        visibility: 'public',
        groups: [{ reference: 'grp-team', access: 'manager' }],
        presentation,
      }),
    )
    expect(error).toBeInstanceOf(GroupDescriptionError)
    expect(error).toMatchObject({ outcome: 'unavailable' })
  })

  it.each([
    ['added', (id: string) => grantReference(id, 'grp-late', 'reader'), 'grp-late', 'reader'],
    ['replaced', (id: string) => grantReference(id, 'grp-board', 'manager'), 'grp-board', 'manager'],
  ])(
    'writes nothing when a hidden grant is %s between the description and the commit',
    async (_, concurrently, reference, access) => {
      const { manager, id } = await setup()
      const { presentation } = await present(manager)
      const concurrent = application(team, () => concurrently(id))
      const before = await documentRow(id)
      const error = await refusal(
        setDelegatedAudience(runtime, manager, concurrent.describer, 'doc', {
          internalAccess: 'none',
          removeHidden: true,
          presentation,
        }),
      )
      expect(error).toMatchObject({ code: 'conflict', message: 'Artefact changed' })
      expect(concurrent.calls).toHaveLength(1)
      expect(await documentRow(id)).toEqual(before)
      expect(await references(id)).toEqual(
        [...new Set(['grp-board', 'grp-design', 'grp-gone', 'grp-old', 'grp-team', reference])].sort(),
      )
      expect(
        (await grantRows(id)).find(({ delegated_group }) => delegated_group === reference),
      ).toMatchObject({
        access,
      })
      expect(await audits()).toEqual([])
    },
  )

  it('writes nothing when authority is lost before the commit or the description is unavailable', async () => {
    const { manager, id } = await setup()
    const demote = () =>
      db.prepare("UPDATE artefact_grants SET access = 'reader' WHERE delegated_group = 'grp-team'").run()
    const before = await documentRow(id)
    const lost = await refusal(
      setDelegatedAudience(runtime, manager, application(team, demote).describer, 'doc', {
        visibility: 'public',
      }),
    )
    expect(lost).toMatchObject({ code: 'forbidden' })
    expect(await documentRow(id)).toEqual(before)
    expect(await audits()).toEqual([])
    await grantReference(id, 'grp-team', 'manager')
    const unavailable: GroupDescriber = { describe: async () => ({ outcome: 'unavailable' }) }
    const refused = await refusedWithoutWrite(id, () =>
      setDelegatedAudience(runtime, manager, unavailable, 'doc', {
        visibility: 'public',
        internalAccess: 'none',
      }),
    )
    expect(refused).toBeInstanceOf(GroupDescriptionError)
  })

  it('changes visibility and internal access independently of grants and links', async () => {
    const { manager, id } = await setup()
    const grants = await grantRows(id)
    const view = await change(manager, { visibility: 'public', internalAccess: 'editor' })
    expect(view).toMatchObject({ visibility: 'public', internalAccess: 'editor', preset: 'public' })
    expect(await grantRows(id)).toEqual(grants)
    expect(await links()).toEqual([{ id: 'link-1', revoked_at: null }])
    expect((await audits()).map(({ action }) => action).sort()).toEqual([
      'artefact.audience',
      'artefact.visibility',
    ])
    await change(manager, { visibility: 'private' })
    expect(await grantRows(id)).toEqual(grants)
  })

  it('never touches a local grant whose group ID equals a reference', async () => {
    const { manager, id } = await setup()
    await localGroup('grp-design', [])
    await grantLocal(id, 'grp-design', 'editor')
    await change(manager, { groups: [{ reference: 'grp-team', access: 'manager' }] })
    const rows = await grantRows(id)
    expect(rows.filter(({ group_id }) => group_id === 'grp-design')).toHaveLength(1)
    expect(await references(id)).not.toContain('grp-design')
  })

  it('enforces 50 grants including hidden ones, unless the confirmed removal makes room', async () => {
    await seedFounder()
    const admin = await delegated('user-admin', { administration: { global: true, scopes: [] } })
    const id = await artefact({ slug: 'doc' })
    const directory: Record<string, Entry> = { 'grp-new': { label: 'New label' } }
    for (let index = 0; index < 50; index += 1) {
      const reference = `grp-${String(index).padStart(2, '0')}`
      if (index < 10) directory[reference] = { label: `Label ${index}` }
      await grantReference(id, reference, 'reader')
    }
    const visible = Array.from({ length: 10 }, (_, index) => ({
      reference: `grp-0${index}`,
      access: 'reader' as const,
    }))
    const added = { reference: 'grp-new', access: 'reader' } as const
    const error = await refusedWithoutWrite(id, () =>
      change(admin, { groups: [...visible, added] }, directory),
    )
    expect(error).toMatchObject({ code: 'invalid_input' })
    // At the cap, removing one visible grant and adding another fits.
    await change(admin, { groups: [...visible.slice(1), added] }, directory)
    expect(await grantRows(id)).toHaveLength(50)
    const view = await change(admin, { groups: [...visible, added], removeHidden: true }, directory)
    expect(view.groups).toHaveLength(11)
    expect(await grantRows(id)).toHaveLength(11)
  })

  it('refuses the batch when a concurrent grant would exceed the cap', async () => {
    await seedFounder()
    const admin = await delegated('user-admin', { administration: { global: true, scopes: [] } })
    const id = await artefact({ slug: 'doc' })
    for (let index = 0; index < 49; index += 1) await grantReference(id, `grp-${index}`, 'reader')
    const before = await grantRows(id)
    // The decision counted 49 + 1; the guard sees the concurrent 50th grant and refuses the batch.
    const concurrent = application({ 'grp-a': { label: 'A' } }, () => grantReference(id, 'grp-49', 'reader'))
    const error = await refusal(
      setDelegatedAudience(runtime, admin, concurrent.describer, 'doc', {
        groups: [{ reference: 'grp-a', access: 'reader' }],
      }),
    )
    expect(error).toBeInstanceOf(ArtefactError)
    expect(await references(id)).toEqual(
      [...before.map(({ delegated_group }) => delegated_group), 'grp-49'].sort(),
    )
  })
})

// #327: equal values and an equal recorded time do not make a recreated grant the one presented.
describe('a replacement grant at the same recorded time', () => {
  afterEach(() => vi.restoreAllMocks())
  const T = 1_800_000_000_000
  const shown: Record<string, Entry> = { 'grp-x': { label: 'X label' } }
  const hidden: Record<string, Entry> = { 'grp-x': {} }
  const regrant = async (manager: DelegatedProjection) => {
    await change(manager, { groups: [] }, shown)
    await change(manager, { groups: [{ reference: 'grp-x', access: 'reader' }] }, shown)
  }

  async function granted() {
    await seedFounder()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(T)
    const manager = await delegated('user-manager', { administration: { global: true, scopes: [] } })
    const id = await artefact({ slug: 'doc' })
    await change(manager, { groups: [{ reference: 'grp-x', access: 'reader' }] }, shown)
    return { clock, manager, id }
  }

  it.each([
    ['the same millisecond', T],
    ['a later time', T + 1],
  ])('refuses a presentation shown before the grant was recreated at %s', async (_, at) => {
    const { clock, manager, id } = await granted()
    const { presentation } = await present(manager, 'doc', hidden)
    clock.mockReturnValue(at)
    await regrant(manager)
    const recreated = await grantRows(id)
    const error = await refusedWithoutWrite(id, () =>
      change(manager, { removeHidden: true, presentation }, hidden),
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect(await grantRows(id)).toEqual(recreated)
    // A fresh presentation of the recreated grant still removes it, with time standing still.
    const view = await change(manager, { removeHidden: true }, hidden)
    expect(view.hidden).toEqual({ active: 0, inactive: 0 })
    expect(await grantRows(id)).toEqual([])
  })

  it('keeps a presentation valid across an independent internal access or visibility change', async () => {
    const { manager, id } = await setup()
    const { presentation } = await present(manager)
    await change(manager, { internalAccess: 'editor', visibility: 'public' })
    const view = await change(manager, { removeHidden: true, presentation })
    expect(view).toMatchObject({ hidden: { active: 0, inactive: 0 }, internalAccess: 'editor' })
    expect(await references(id)).toEqual(['grp-design', 'grp-team'])
  })

  it('refuses the write when the grant is recreated between the operation read and the commit', async () => {
    const { manager, id } = await granted()
    const outer = bound('user-outer')
    const actor = await projectDelegatedActor(
      db,
      outer,
      confirmation(outer, { administration: { global: true, scopes: [] } }),
    )
    if (!actor) throw new Error('Expected a projected actor')
    const { presentation } = await delegatedAudience(runtime, actor, application(hidden).describer, 'doc')
    const concurrent = application(hidden, () => regrant(manager))
    const audited = (await audits()).length
    const error = await refusal(
      setDelegatedAudience(runtime, actor, concurrent.describer, 'doc', { removeHidden: true, presentation }),
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect(await references(id)).toEqual(['grp-x'])
    // The two concurrent writes are audited; the refused one leaves no entry and no attribution.
    expect(await audits()).toHaveLength(audited + 2)
    expect(await db.prepare('SELECT count(*) AS n FROM members WHERE id = ?').bind(actor.id).first('n')).toBe(
      0,
    )
  })
})
