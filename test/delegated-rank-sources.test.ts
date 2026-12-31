import { describe, expect, it } from 'vitest'
import type { InheritedRank } from '../src/core/actor-confirmation'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { accessLevel } from '../src/core/artefact-access'
import { head } from '../src/core/artefact-head'
import { getArtefactDetails } from '../src/core/artefact-queries'
import { editNotes, listArtefacts } from '../src/core/artefacts'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { runDelegatedOperation } from '../src/core/operation'
import { db, inheriting, rank } from './actor-projection-helpers'
import { delegatedDirectory, type Person } from './delegated-directory'
import { delegatedActor, delegatedDocument } from './delegated-documents'
import { type Facts, human } from './delegated-examples-harness'
import { runtime, setupDelegatedOperations } from './delegated-operation-harness'
import { setupStorage } from './http'

// Where a person's access to a document comes from. Documents are seeded with stored levels that no
// delegated write produces, so that reading one of them would show.
setupStorage()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const levels = ['none', 'reader', 'editor', 'manager'] as const
const code = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'allowed',
    (error: { code?: string }) => error.code ?? String(error),
  )

const inherits = (facts: Partial<Facts>, who = 'user-1') => delegatedActor(who, facts)
const at = (ref: string, inherited_rank: InheritedRank) => inheriting(ref, { inherited_rank })

// The rank of each document as the actor gets it. The head, the rank SQL, the list, the catalogue page, its
// counts, the detail page and a guarded write must all agree.
async function decided(actor: DelegatedProjection, slugs: readonly string[]) {
  const listed = (await listArtefacts(runtime, actor, {})).artefacts
  const page = await searchArtefacts(runtime, actor, new URLSearchParams())
  const counts = await catalogueCounts(runtime, actor)
  const seen: Record<string, string | null> = {}
  for (const slug of slugs) {
    const row = await head(db, slug, actor)
    if (!row) throw new Error(`Unknown document ${slug}`)
    const access = accessLevel(row.rank)
    expect(await rank(actor, row.id), slug).toBe(row.rank)
    expect(listed.find((entry) => entry.slug === slug)?.access ?? null, slug).toBe(access)
    expect(
      page.artefacts.some((entry) => entry.slug === slug),
      slug,
    ).toBe(access !== null)
    const detail = await getArtefactDetails(runtime, actor, slug).catch(() => null)
    expect(detail?.access ?? null, slug).toBe(access)
    const write = await code(editNotes(runtime, actor, { slug, notes: null, expectedRevision: row.revision }))
    expect(write, slug).toBe(access === null ? 'not_found' : access === 'reader' ? 'forbidden' : 'allowed')
    seen[slug] = access
  }
  const readable = Object.values(seen).filter((access) => access !== null).length
  expect(counts?.all).toBe(readable)
  expect(page.artefacts).toHaveLength(readable)
  return seen
}

// One document for each stored level in A, and one with the highest level wherever A's rank must not reach.
async function seedLevels() {
  for (const internalAccess of levels)
    await delegatedDocument({ slug: `a-${internalAccess}`, context: a, owner: 'someone', internalAccess })
  const highest = { owner: 'someone', internalAccess: 'manager' } as const
  await delegatedDocument({ slug: 'in-b', context: b, ...highest })
  await delegatedDocument({ slug: 'foreign', context: a, at: 'forge-other', ...highest })
  await delegatedDocument({ slug: 'legacy', context: null, ...highest })
}
const seeded = [...levels.map((level) => `a-${level}`), 'in-b', 'foreign', 'legacy']
const onlyA = (access: string | null, inB: string | null = null) => ({
  ...Object.fromEntries(levels.map((level) => [`a-${level}`, access])),
  'in-b': inB,
  foreign: null,
  legacy: null,
})

describe('the rank inherited in a context', () => {
  it.each(levels)('is %s in its own context, whatever level a document stores', async (held) => {
    await seedLevels()
    const actor = await inherits({ contexts: [at(a, held), at(b, 'none')] })
    expect(await decided(actor, seeded)).toEqual(onlyA(held === 'none' ? null : held))
  })

  it('lends nothing to another context, instance or a document without one', async () => {
    await seedLevels()
    const both = await inherits({ contexts: [at(a, 'reader'), at(b, 'manager')] })
    expect(await decided(both, seeded)).toEqual(onlyA('reader', 'manager'))
    // Scopes and groups named like the context are no attachment, and every power is no rank.
    const powers = { create: true, target_internal: true, open_identified: true, open_anonymous: true }
    const without = await inherits({
      contexts: [inheriting(a, powers)],
      groups: [a, b],
      administration: { global: false, scopes: [a, b] },
    })
    expect(await decided(without, seeded)).toEqual(onlyA(null))
    // Global administration alone reaches them all, another instance included.
    const admin = await inherits({ administration: { global: true, scopes: [] } })
    expect(await decided(admin, seeded)).toEqual(Object.fromEntries(seeded.map((slug) => [slug, 'manager'])))
  })

  const grants = (access: 'reader' | 'editor' | 'manager') => [
    { reference: 'grp-team', affiliation: 'internal' as const, access },
  ]
  const team = { groups: ['grp-team'] }
  const admin = { administration: { global: true, scopes: [] } }
  async function seedSources() {
    const document = { context: a, owner: 'someone' }
    await delegatedDocument({ ...document, slug: 'grant-reader', grants: grants('reader') })
    await delegatedDocument({ ...document, slug: 'grant-editor', grants: grants('editor') })
    await delegatedDocument({ ...document, slug: 'grant-manager', grants: grants('manager') })
    await delegatedDocument({ ...document, slug: 'public', visibility: 'public' })
    await delegatedDocument({ ...document, slug: 'owned', owner: 'user-1' })
    await delegatedDocument({
      ...document,
      slug: 'owned-granted',
      owner: 'user-1',
      grants: grants('reader'),
    })
  }

  // The expected ranks follow the order of the seeded documents.
  const sources = ['grant-reader', 'grant-editor', 'grant-manager', 'public', 'owned', 'owned-granted']
  it.each<[string, Partial<Facts>, (string | null)[]]>([
    [
      'the rank where it is above a grant, a grant where it is above the rank',
      { ...team, contexts: [at(a, 'editor')] },
      ['editor', 'editor', 'manager', 'editor', 'manager', 'manager'],
    ],
    [
      'none, which vetoes no grant, ownership or public reading',
      { ...team, contexts: [at(a, 'none')] },
      ['reader', 'editor', 'manager', 'reader', 'manager', 'manager'],
    ],
    [
      'a rank in another context, which leaves a detached owner their grant alone',
      { ...team, contexts: [at(b, 'manager')] },
      ['reader', 'editor', 'manager', 'reader', null, 'reader'],
    ],
    [
      'global administration, which needs no context',
      { ...admin, contexts: [] },
      ['manager', 'manager', 'manager', 'manager', 'manager', 'manager'],
    ],
    [
      'an external attachment, which gives nothing: only the public document opens',
      { affiliation: 'external', ...team, contexts: [at(a, 'none')] },
      [null, null, null, 'reader', null, null],
    ],
  ])('takes the highest of every source: %s', async (_, facts, ranks) => {
    await seedSources()
    const expected = Object.fromEntries(sources.map((slug, index) => [slug, ranks[index]]))
    expect(await decided(await inherits(facts), sources)).toEqual(expected)
  })

  // Every document stores the highest level, which stays unread, and opts out of inherited access.
  it.each<[string, string, Partial<Facts>, (string | null)[]]>([
    ['the highest inherited rank', 'user-1', { contexts: [at(a, 'manager')] }, [null, null, null, 'reader']],
    [
      'an internal group',
      'user-1',
      { ...team, contexts: [at(a, 'manager')] },
      [null, 'editor', null, 'reader'],
    ],
    [
      'an external group',
      'user-1',
      { affiliation: 'external', groups: ['grp-partners'], contexts: [at(a, 'none')] },
      [null, null, 'reader', 'reader'],
    ],
    [
      'the owner, without any rank',
      'someone',
      { contexts: [at(a, 'none')] },
      ['manager', 'manager', 'manager', 'manager'],
    ],
    ['a global administrator', 'user-1', admin, ['manager', 'manager', 'manager', 'manager']],
  ])('is nothing on a document that opted out: %s', async (_, who, facts, ranks) => {
    const document = {
      context: a,
      owner: 'someone',
      internalAccess: 'manager',
      inheritsAccess: false,
    } as const
    await delegatedDocument({ ...document, slug: 'closed' })
    await delegatedDocument({ ...document, slug: 'closed-team', grants: grants('editor') })
    const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
    await delegatedDocument({ ...document, slug: 'closed-partners', grants: [partners] })
    await delegatedDocument({ ...document, slug: 'closed-public', visibility: 'public' })
    const slugs = ['closed', 'closed-team', 'closed-partners', 'closed-public']
    const expected = Object.fromEntries(slugs.map((slug, index) => [slug, ranks[index]]))
    expect(await decided(await inherits(facts, who), slugs)).toEqual(expected)
  })

  it('changes what a person sees and writes with the facts alone, without a document write', async () => {
    await delegatedDocument({ slug: 'guide', context: a, owner: 'someone', internalAccess: 'manager' })
    const people: Record<string, Person> = { 'user-ada': { label: 'Ada' } }
    const { target } = delegatedDirectory({ people })
    // One protected operation: what the catalogue shows under `held`, then one write if asked.
    const operate = async (held: InheritedRank, write?: number) => {
      people['user-ada'].contexts = [at(a, held)]
      return runDelegatedOperation(target, 'artefact.edit', a, human('user-ada'), async ({ actor }) => ({
        listed: (await searchArtefacts(target, actor, new URLSearchParams())).artefacts.map(
          ({ slug }) => slug,
        ),
        counted: (await catalogueCounts(target, actor))?.all,
        write:
          write === undefined
            ? null
            : await code(editNotes(target, actor, { slug: 'guide', notes: null, expectedRevision: write })),
      }))
    }
    const stored = async () =>
      (
        await db.batch([
          db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
          db.prepare('SELECT * FROM revisions ORDER BY rowid'),
          db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
          db.prepare("SELECT * FROM audit_log WHERE action <> 'authority.lookup' ORDER BY rowid"),
        ])
      ).map(({ results }) => results)
    const shown = { listed: ['guide'], counted: 1 }
    const hidden = { listed: [], counted: 0 }
    const initial = await stored()
    expect(await operate('reader', 1)).toEqual({ ...shown, write: 'forbidden' })
    expect(await operate('none', 1)).toEqual({ ...hidden, write: 'not_found' })
    expect(await stored()).toEqual(initial)
    expect(await operate('editor', 1)).toEqual({ ...shown, write: 'allowed' })
    const revised = await stored()
    expect(revised).not.toEqual(initial)
    expect(await operate('reader', 2)).toEqual({ ...shown, write: 'forbidden' })
    expect(await operate('none')).toEqual({ ...hidden, write: null })
    expect(await stored()).toEqual(revised)
  })
})
