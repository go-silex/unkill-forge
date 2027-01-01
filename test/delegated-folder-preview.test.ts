import { beforeEach, expect, it } from 'vitest'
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
  expect(slugs(await previewFolder(runtime, everywhere, tag, 'grp-client'))).toEqual(seen)
  // Without a rank in the other context, its title stays out.
  const here = await delegated('lead', { contexts: [inheriting(unit, held)] })
  expect(slugs(await previewFolder(runtime, here, tag, 'grp-client'))).toEqual(
    seen.filter((slug) => slug !== 'elsewhere'),
  )
  for (const facts of [{ contexts: [inheriting(unit, { inherited_rank: 'reader' })] }, {}])
    await expect(
      previewFolder(runtime, await delegated('reader', facts), tag, 'grp-client'),
    ).rejects.toMatchObject({ code: 'forbidden' })
})
