import { beforeEach, describe, expect, it } from 'vitest'
import { configuration, type Runtime } from '../src/config'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { publish, setArtefactTitle, setAudience } from '../src/core/artefacts'
import type { GroupDescriber } from '../src/core/delegated-audience'
import { reviewGroupShare, type ShareReview, shareWithGroup } from '../src/core/group-share'
import {
  type ChosenDocument,
  maxSharedDocuments,
  type ReviewedDocument,
} from '../src/core/group-share-recipient'
import type { Member } from '../src/core/index'
import type { OperationContext } from '../src/core/operation'
import {
  allPowers,
  db,
  delegated,
  grantReference,
  inheriting,
  localGroup,
  localMember,
  seedFounder,
  unit,
} from './actor-projection-helpers'
import { delegatedDocument } from './delegated-documents'
import { configuredEnv, setupStorage } from './http'

setupStorage()

function core(settings: Record<string, string> = {}, database = db): Runtime {
  const env = { ...configuredEnv(settings), DB: database }
  const config = configuration(env)
  if (!config) throw new Error('Expected a valid configuration')
  return { env, config }
}
const runtime = core()
// Runs `change` right before the first write batch.
function racing(change: () => Promise<unknown>): Runtime {
  let raced = false
  const DB = new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property)
      if (property !== 'batch') return typeof value === 'function' ? value.bind(target) : value
      return async (statements: D1PreparedStatement[]) => {
        if (!raced) {
          raced = true
          await change()
        }
        return target.batch(statements)
      }
    },
  })
  return core({}, DB)
}

const tag = 'client-acme'
const client = (group: string) => ({ tag, group })
const ready = (reviews: ShareReview[]): ReviewedDocument[] =>
  reviews.flatMap((review) => (review.status === 'ready' ? [review.reviewed] : []))
const outcomes = (entries: { slug: string; status: string; reason?: string }[]) =>
  entries.map(({ slug, status, reason }) => [slug, reason ?? status])
const readers = (id: string) =>
  db
    .prepare(
      `SELECT COALESCE(group_id, delegated_group) AS name, access FROM artefact_grants
       WHERE artefact_id = ? ORDER BY name`,
    )
    .bind(id)
    .all<{ name: string; access: string }>()
    .then(({ results }) => results.map(({ name, access }) => `${name}:${access}`))

describe('standalone', () => {
  let owner: Member
  let other: Member
  let operation: OperationContext
  const page = (content: string) => [{ path: 'index.html', content }]
  async function document(slug: string, by = owner, groups: { group: string; access: 'reader' }[] = []) {
    await publish(runtime, by, {
      slug,
      mode: 'replace',
      files: page(slug),
      tags: [tag],
      audience: { internalAccess: 'reader', groups },
    })
    const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
    if (!id) throw new Error('Expected a document')
    return { id, slug }
  }
  const revise = (slug: string) =>
    publish(runtime, owner, { slug, mode: 'replace', files: page('A later version') })

  beforeEach(async () => {
    await seedFounder()
    owner = await localMember('owner')
    other = await localMember('other')
    operation = { actor: owner, groups: null }
    await localGroup('client-a', [], 'external')
    await localGroup('client-b', [], 'external')
    await localGroup('team', [])
  })

  it('answers for each document, keeps its other groups and lets no refusal stop the rest', async () => {
    const first = await document('first', owner, [{ group: 'client-b', access: 'reader' }])
    const held = await document('held', owner, [{ group: 'client-a', access: 'reader' }])
    const foreign = await document('foreign', other)
    const last = await document('last')
    const gone = { id: 'gone', slug: 'gone' }
    const chosen = [first, held, foreign, gone, last]

    const { name, reviews } = await reviewGroupShare(runtime, operation, client('client-a'), chosen)
    expect(name).toBe('client-a')
    expect(outcomes(reviews)).toEqual([
      ['first', 'ready'],
      ['held', 'already'],
      ['foreign', 'not_allowed'],
      ['gone', 'not_allowed'],
      ['last', 'ready'],
    ])
    expect(await readers(first.id)).toEqual(['client-b:reader'])

    // A forged confirmation of the others changes nothing either.
    const sent = chosen.map(
      (document) =>
        ready(reviews).find(({ id }) => id === document.id) ?? { ...document, updatedAt: 1, grants: '' },
    )
    const { results } = await shareWithGroup(runtime, operation, client('client-a'), sent)
    expect(outcomes(results)).toEqual([
      ['first', 'shared'],
      ['held', 'already'],
      ['foreign', 'not_allowed'],
      ['gone', 'not_allowed'],
      ['last', 'shared'],
    ])
    expect(await readers(first.id)).toEqual(['client-a:reader', 'client-b:reader'])
    expect(await readers(last.id)).toEqual(['client-a:reader'])
    expect(await readers(foreign.id)).toEqual([])
    // Sent twice, the confirmation reports what it finds.
    expect(outcomes((await shareWithGroup(runtime, operation, client('client-a'), sent)).results)[0]).toEqual(
      ['first', 'already'],
    )
  })

  it.each([
    ['a new version', (slug: string) => revise(slug)],
    [
      'a new title',
      async (slug: string) => {
        const row = await db
          .prepare('SELECT id, updated_at AS updatedAt FROM artefacts WHERE slug = ?')
          .bind(slug)
          .first<{ id: string; updatedAt: number }>()
        if (!row) throw new Error('Expected a document')
        await setArtefactTitle(runtime, owner, slug, 'Another title', row)
      },
    ],
    [
      'another group',
      (slug: string) =>
        setAudience(runtime, owner, slug, { groups: [{ group: 'client-b', access: 'reader' }] }),
    ],
  ])('does not share a document that got %s since the review', async (_change, change) => {
    const changed = await document('changed')
    const steady = await document('steady')
    const { reviews } = await reviewGroupShare(runtime, operation, client('client-a'), [changed, steady])
    // Before the confirmation, then in the last moment before its write.
    await change('changed')
    const { results } = await shareWithGroup(runtime, operation, client('client-a'), ready(reviews))
    expect(outcomes(results)).toEqual([
      ['changed', 'changed'],
      ['steady', 'shared'],
    ])
    expect(await readers(changed.id)).not.toContain('client-a:reader')

    const late = await document('late')
    const again = await reviewGroupShare(runtime, operation, client('client-a'), [late])
    const raced = await shareWithGroup(
      racing(() => change('late')),
      operation,
      client('client-a'),
      ready(again.reviews),
    )
    expect(outcomes(raced.results)).toEqual([['late', 'changed']])
    expect(await readers(late.id)).not.toContain('client-a:reader')
  })

  it('keeps the restriction of external sharing', async () => {
    const restricted = core({ EXTERNAL_SHARING: JSON.stringify({ restricted: true, group: 'team' }) })
    const chosen = [await document('doc')]
    const { reviews } = await reviewGroupShare(runtime, operation, client('client-a'), chosen)
    const refused = await reviewGroupShare(restricted, operation, client('client-a'), chosen)
    expect(outcomes(refused.reviews)).toEqual([['doc', 'not_allowed']])
    const { results } = await shareWithGroup(restricted, operation, client('client-a'), ready(reviews))
    expect(outcomes(results)).toEqual([['doc', 'not_allowed']])
    expect(await readers(chosen[0].id)).toEqual([])
  })

  it('opens nothing to an internal or archived group, nor for an external person', async () => {
    const chosen = [await document('doc')]
    const { reviews } = await reviewGroupShare(runtime, operation, client('client-a'), chosen)
    expect(outcomes((await reviewGroupShare(runtime, operation, client('team'), chosen)).reviews)).toEqual([
      ['doc', 'group'],
    ])
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'client-a'").run()
    const { name, results } = await shareWithGroup(runtime, operation, client('client-a'), ready(reviews))
    expect([name, ...outcomes(results)]).toEqual([null, ['doc', 'group']])
    const outsider = { actor: await localMember('outsider', { affiliation: 'external' }), groups: null }
    await expect(reviewGroupShare(runtime, outsider, client('client-b'), chosen)).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('takes a bounded list of different documents', async () => {
    const list = (length: number): ChosenDocument[] =>
      Array.from({ length }, (_, at) => ({ id: `id-${at}`, slug: `doc-${at}` }))
    for (const chosen of [[], list(maxSharedDocuments + 1), [...list(1), ...list(1)]])
      await expect(reviewGroupShare(runtime, operation, client('client-a'), chosen)).rejects.toMatchObject({
        code: 'invalid_input',
      })
    expect(
      (await reviewGroupShare(runtime, operation, client('client-a'), list(maxSharedDocuments))).reviews,
    ).toHaveLength(maxSharedDocuments)
  })
})

describe('delegated', () => {
  const calls: string[][] = []
  const internal = new Set(['grp-team', 'grp-partners'])
  // `grp-hidden` is not discoverable. Like the one of an operation, this query answers once.
  function query(): GroupDescriber {
    let used = false
    return {
      async describe(refs) {
        if (used) throw new Error('An operation makes at most one query')
        used = true
        calls.push([...refs].sort())
        return {
          outcome: 'described',
          groups: refs.map((ref) =>
            ref === 'grp-hidden'
              ? { ref, discoverable: false, active: true }
              : {
                  ref,
                  discoverable: true,
                  active: ref !== 'grp-closed',
                  eligible: ref !== 'grp-closed',
                  label: `Label ${ref}`,
                  kind: 'team',
                  affiliation: internal.has(ref) ? 'internal' : 'external',
                },
          ),
        }
      },
    }
  }
  const operation = (actor: DelegatedProjection, context: string | null = unit) =>
    ({ actor, groups: query(), context }) as OperationContext
  const manager = (powers: object = allPowers) =>
    delegated('user-manager', {
      contexts: [inheriting(unit, powers), inheriting('ctx-other', allPowers)],
    })
  const document = async (slug: string, context: string | null = unit, owner = 'user-manager') => {
    const id = await delegatedDocument({ slug, context, owner, at: 'forge-example' })
    await db.prepare('INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, ?)').bind(id, tag).run()
    return { slug, id }
  }
  beforeEach(async () => {
    calls.length = 0
    await seedFounder()
  })

  it('describes the groups once and answers for each document of the context', async () => {
    const actor = await manager()
    const first = await document('first')
    await grantReference(first.id, 'grp-team', 'editor')
    await grantReference(first.id, 'grp-hidden', 'reader')
    const held = await document('held')
    await grantReference(held.id, 'grp-client', 'reader', 'external')
    const elsewhere = await document('elsewhere', 'ctx-other')
    const foreign = await document('foreign', unit, 'user-else')
    const unbound = await document('unbound', null)
    const chosen = [first, held, elsewhere, foreign, unbound]
    const expected = [
      ['held', 'already'],
      ['elsewhere', 'apart'],
      ['foreign', 'not_allowed'],
      ['unbound', 'not_allowed'],
    ]

    const { name, reviews } = await reviewGroupShare(runtime, operation(actor), client('grp-client'), chosen)
    expect(name).toBe('Label grp-client')
    expect(outcomes(reviews)).toEqual([['first', 'ready'], ...expected])
    const sent = chosen.map(
      (document) =>
        ready(reviews).find(({ id }) => id === document.id) ?? { ...document, updatedAt: 1, grants: '' },
    )
    const { results } = await shareWithGroup(runtime, operation(actor), client('grp-client'), sent)
    expect(outcomes(results)).toEqual([['first', 'shared'], ...expected])
    expect(await readers(first.id)).toEqual(['grp-client:reader', 'grp-hidden:reader', 'grp-team:editor'])
    expect(await readers(elsewhere.id)).toEqual([])
    const described = ['grp-client', 'grp-hidden', 'grp-team']
    expect(calls).toEqual([described, described])
  })

  it('does not share a version or an audience nobody reviewed', async () => {
    const actor = await manager()
    const revised = await document('revised')
    const regrouped = await document('regrouped')
    const { reviews } = await reviewGroupShare(runtime, operation(actor), client('grp-client'), [
      revised,
      regrouped,
    ])
    const changes = async () => {
      // As a new revision does (`revision-commit.ts`).
      await db.prepare('UPDATE artefacts SET updated_at = updated_at + 1 WHERE id = ?').bind(revised.id).run()
      await grantReference(regrouped.id, 'grp-team', 'reader')
    }
    const raced = await shareWithGroup(
      racing(changes),
      operation(actor),
      client('grp-client'),
      ready(reviews),
    )
    expect(outcomes(raced.results)).toEqual([
      ['revised', 'changed'],
      ['regrouped', 'changed'],
    ])
    expect(await readers(revised.id)).toEqual([])
    expect(await readers(regrouped.id)).toEqual(['grp-team:reader'])
  })

  it('needs the power to open and an external group the person may see', async () => {
    const chosen = [await document('doc')]
    const without = await manager({ create: true, target_internal: true })
    const first = await reviewGroupShare(runtime, operation(without), client('grp-client'), chosen)
    expect(outcomes(first.reviews)).toEqual([['doc', 'not_allowed']])
    const actor = await manager()
    for (const group of ['grp-hidden', 'grp-partners']) {
      const { name, reviews } = await reviewGroupShare(runtime, operation(actor), client(group), chosen)
      expect([name, ...outcomes(reviews)]).toEqual([null, ['doc', 'group']])
    }
    // A grant that stayed on a closed group gives nobody access.
    await grantReference(chosen[0].id, 'grp-closed', 'reader', 'external')
    const closed = await reviewGroupShare(runtime, operation(actor), client('grp-closed'), chosen)
    expect(outcomes(closed.reviews)).toEqual([['doc', 'group']])
  })
})
