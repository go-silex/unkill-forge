import { describe, expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Actor } from '../src/core/actor-projection'
import { artefactView } from '../src/core/artefact-view'
import { type AudienceLevel, audienceFilters } from '../src/core/audience-level'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { documentReaders } from '../src/core/document-readers'
import {
  artefact,
  db,
  delegated,
  grantLocal,
  grantReference,
  inheriting,
  localGroup,
  localMember,
  seedFounder,
} from './actor-projection-helpers'
import { configuredEnv, setupStorage } from './http'

setupStorage()

const environment = configuredEnv()
const config = configuration(environment)
if (!config) throw new Error('Expected configuration')
const runtime = { env: { ...environment, DB: db }, config }
const context = 'ctx-studio'

type Audience = {
  inside: boolean
  groups?: ('internal' | 'external')[]
  visibility?: 'public'
  link?: true
  unbound?: true
}
// Each document carries the stored facts of both modes, so one table states the rule for each.
const table: [name: string, audience: Audience, level: Partial<AudienceLevel>][] = [
  ['open-inside', { inside: true }, { scope: 'internal' }],
  ['open-to-team-too', { inside: true, groups: ['internal'] }, { scope: 'internal' }],
  ['open-to-client-too', { inside: true, groups: ['external'] }, { scope: 'internal', client: true }],
  ['unbound', { inside: true, unbound: true }, { scope: 'internal' }],
  ['closed', { inside: false }, { scope: 'private' }],
  ['closed-team', { inside: false, groups: ['internal'] }, { scope: 'team' }],
  ['closed-client', { inside: false, groups: ['external'] }, { scope: 'private', client: true }],
  ['closed-both', { inside: false, groups: ['internal', 'external'] }, { scope: 'team', client: true }],
  ['closed-link', { inside: false, link: true }, { scope: 'private', shared: true }],
  ['world', { inside: false, visibility: 'public', groups: ['external'] }, { scope: 'public' }],
]

async function seed() {
  await seedFounder()
  await localGroup('internal', [])
  await localGroup('external', [], 'external')
  await localGroup('archived', [], 'external', 'archived')
  for (const [slug, { inside, groups = [], visibility, link, unbound }] of table) {
    const id = await artefact({
      slug,
      visibility,
      internal: inside ? 'reader' : 'none',
      context: unbound ? null : context,
    })
    await db.batch([
      db.prepare('UPDATE artefacts SET inherits_access = ? WHERE id = ?').bind(Number(inside), id),
      db
        .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at)
          SELECT id, 1, created_by, 1 FROM artefacts WHERE id = ?`)
        .bind(id),
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          VALUES (?, 1, 'index.html', ?, 1, 'text/html')`)
        .bind(id, '0'.repeat(64)),
      db
        .prepare(`INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at, revoked_at)
          SELECT id, id, id, 'sealed', created_by, 1, ?2 FROM artefacts WHERE id = ?1`)
        .bind(id, link ? null : 1),
    ])
    // An archived group opens nothing, so it never appears in a level.
    for (const group of ['archived', ...groups]) await grantLocal(id, group, 'reader')
    for (const group of groups) await grantReference(id, `grp-${group}`, 'reader', group)
  }
}

// What each surface says of every document this actor can read; they must agree.
async function levels(actor: Actor) {
  const { artefacts } = await searchArtefacts(runtime, actor, new URLSearchParams())
  for (const { id, slug, level } of artefacts) {
    expect((await documentReaders(db, actor, id)).level, slug).toEqual(level)
    const view = await artefactView(runtime, { actor, groups: null }, slug)
    expect(view.artefact.level, slug).toEqual(level)
  }
  const counts = await catalogueCounts(runtime, actor)
  for (const filter of audienceFilters) {
    const found = await searchArtefacts(runtime, actor, new URLSearchParams(), filter)
    const expected = artefacts.filter(
      ({ level }) =>
        level.scope === filter ||
        (filter === 'client' && level.client) ||
        (filter === 'shared' && level.shared),
    )
    expect(found.artefacts, filter).toEqual(expected)
    expect(counts?.[filter], filter).toBe(expected.length)
  }
  return Object.fromEntries(artefacts.map(({ slug, level }) => [slug, level]))
}
const complete = (level: Partial<AudienceLevel>) => ({ client: false, shared: false, ...level })
const all = Object.fromEntries(table.map(([slug, , level]) => [slug, complete(level)]))

describe('the level of a document', () => {
  it('is the same on every surface, standalone and for a delegated administrator', async () => {
    await seed()
    expect(await levels(await localMember('admin', { role: 'admin' }))).toEqual(all)
    const administrator = await delegated('admin', { administration: { global: true, scopes: [] } })
    // Nobody inherits access to a document without a context.
    expect(await levels(administrator)).toEqual({ ...all, unbound: complete({ scope: 'private' }) })
  })

  it('tells every delegated person inside the same, and a client nothing of a team inside', async () => {
    await seed()
    // Through the context, as an Editor: a client is mentioned, as in the room's comment form.
    const inside = await delegated('inside', {
      contexts: [inheriting(context, { inherited_rank: 'editor' })],
    })
    expect(await levels(inside)).toEqual({
      'open-inside': complete({ scope: 'internal' }),
      'open-to-team-too': complete({ scope: 'internal' }),
      'open-to-client-too': complete({ scope: 'internal', client: true }),
      world: complete({ scope: 'public' }),
    })
    const { results } = await db.prepare('SELECT id, slug FROM artefacts').all<{ id: string; slug: string }>()
    const outside = async (name: string) =>
      (await documentReaders(db, inside, results.find(({ slug }) => slug === name)!.id)).outside
    expect(await Promise.all(['open-to-client-too', 'open-to-team-too', 'world'].map(outside))).toEqual([
      'groups',
      null,
      'anyone',
    ])
    // Through their team: so it is there.
    const teammate = await levels(await delegated('teammate', { groups: ['grp-internal'] }))
    expect(teammate['closed-both']).toEqual(complete({ scope: 'team', client: true }))
    expect(teammate['closed-team']).toEqual(complete({ scope: 'team' }))
    // From outside: whether a team also reads it stays unsaid, and is not called private.
    const client = await levels(
      await delegated('client', { affiliation: 'external', groups: ['grp-external'] }),
    )
    expect(client['closed-both']).toEqual(client['closed-client'])
    expect(client['closed-client']).toEqual(complete({ scope: null, client: true }))
  })
})
