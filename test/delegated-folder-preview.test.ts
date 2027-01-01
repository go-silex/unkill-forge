import { beforeEach, expect, it } from 'vitest'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { searchArtefacts } from '../src/core/catalogue'
import { previewFolder } from '../src/core/folder-preview'
import {
  allPowers,
  artefact,
  db,
  delegated,
  grantReference,
  inheriting,
  seedFounder,
  unit,
} from './actor-projection-helpers'
import { admit, environment } from './delegated-operation-harness'
import { families } from './folders-helpers'
import { setupStorage } from './http'

setupStorage()
beforeEach(seedFounder)

const tag = 'client-acme'
const slugs = ({ artefacts }: { artefacts: { slug: string }[] }) => artefacts.map(({ slug }) => slug)

it('lists what the rank rule opens to an external person with only this group', async () => {
  const runtime = admit({ ...environment, CATALOGUE_FACETS: families })
  const seeds = [
    { slug: 'shared' },
    { slug: 'internal' },
    { slug: 'open', visibility: 'public' },
    { slug: 'elsewhere', context: 'ctx-other' },
    { slug: 'other-client' },
  ]
  const ids = new Map<string, string>()
  for (const seed of seeds) {
    const id = await artefact(seed)
    ids.set(seed.slug, id)
    await db.prepare('INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, ?)').bind(id, tag).run()
  }
  const grant = (slug: string, group: string) =>
    grantReference(ids.get(slug) ?? '', group, 'reader', 'external')
  await grant('shared', 'grp-client')
  await grant('elsewhere', 'grp-client')
  await grant('other-client', 'grp-other')

  const client = await delegated('client', { affiliation: 'external', groups: ['grp-client'] })
  const seen = slugs(await searchArtefacts(runtime, client, new URLSearchParams({ facet: tag })))
  expect(seen.toSorted()).toEqual(['elsewhere', 'open', 'shared'])

  const held = { ...allPowers, inherited_rank: 'manager' } as const
  const everywhere = await delegated('chief', {
    contexts: [inheriting(unit, held), inheriting('ctx-other', held)],
  })
  const preview = async (actor: DelegatedProjection) => {
    const shown = await previewFolder(runtime, actor, tag, 'grp-client')
    return shown && { slugs: slugs(shown), unseen: shown.unseen }
  }
  expect(await preview(everywhere)).toEqual({ slugs: seen, unseen: 0 })
  // Without a rank in the other context, its title stays out and it only counts.
  const here = await delegated('lead', { contexts: [inheriting(unit, held)] })
  expect(await preview(here)).toEqual({ slugs: seen.filter((slug) => slug !== 'elsewhere'), unseen: 1 })
  for (const facts of [{ contexts: [inheriting(unit, { inherited_rank: 'reader' })] }, {}])
    await expect(
      previewFolder(runtime, await delegated('reader', facts), tag, 'grp-client'),
    ).rejects.toMatchObject({ code: 'forbidden' })
})

it('gives pages that do not tell one client group from another', async () => {
  const runtime = admit({ ...environment, CATALOGUE_FACETS: families })
  const groups = ['grp-a', `grp-${'long'.repeat(30)}`]
  for (let at = 0; at < 51; at++) {
    const id = await artefact({ slug: `page-${at}` })
    await db.prepare('INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, ?)').bind(id, tag).run()
    for (const group of groups) await grantReference(id, group, 'reader', 'external')
  }
  const chief = await delegated('chief', {
    contexts: [inheriting(unit, { ...allPowers, inherited_rank: 'manager' })],
  })
  const [first, second] = await Promise.all(
    groups.map(async (group) => (await previewFolder(runtime, chief, tag, group))?.nextCursor ?? ''),
  )
  expect(first).not.toBe('')
  expect(first?.length).toBe(second?.length)
})
