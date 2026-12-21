import { describe, expect, it } from 'vitest'
import { galleryPreviewSlugs } from '../src/core/gallery-previews'
import { activeMember } from '../src/core/index'
import {
  artefact,
  db,
  delegated,
  grantLocal,
  grantReference,
  localGroup,
  localMember,
  seedFounder,
} from './actor-projection-helpers'
import { runtime } from './delegated-operation-harness'
import { setupStorage } from './http'

setupStorage()

async function covered(slug: string, options: { visibility?: string; internal?: string } = {}) {
  const id = await artefact({ slug, ...options })
  await db
    .prepare(`INSERT INTO generated_covers (artefact_id, revision, retry_at, jpeg)
      VALUES (?, 1, NULL, X'FFD8FF00')`)
    .bind(id)
    .run()
  return id
}

// The page's operation selects the heads whose cover it may show (#336); delivering a delegated
// cover is #337, so this is the source that delivery will bind to the page.
describe('delegated preview selection', () => {
  it('selects only heads the operation facts can read, never through local grants', async () => {
    await seedFounder()
    await localMember('alice')
    await localGroup('local-team', ['alice'])
    const granted = await covered('granted')
    await grantReference(granted, 'grp-1', 'reader')
    await grantLocal(await covered('local-only'), 'local-team', 'manager')
    await covered('public', { visibility: 'public' })
    await covered('internal', { internal: 'reader' })
    await artefact({ slug: 'uncovered', internal: 'reader' })
    const slugs = ['granted', 'local-only', 'public', 'internal', 'uncovered']

    const member = await delegated('alice', { groups: ['grp-1'] })
    expect([...(await galleryPreviewSlugs(runtime, slugs, member))].sort()).toEqual([
      'granted',
      'internal',
      'public',
    ])
    // External facts keep the independent public cover and lose internal access.
    const guest = await delegated('guest', { affiliation: 'external' })
    expect([...(await galleryPreviewSlugs(runtime, slugs, guest))]).toEqual(['public'])
    // The standalone member still selects through the local grant.
    const local = await activeMember(db, 'alice')
    if (!local) throw new Error('Expected the local member')
    expect([...(await galleryPreviewSlugs(runtime, ['local-only'], local))]).toEqual(['local-only'])
  })
})
