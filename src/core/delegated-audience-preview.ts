import type { Runtime } from '../config'
import type { ContextualProjection } from './actor-projection'
import type { ArtefactAccess, InternalAccess } from './artefact-access'
import type { Visibility } from './artefact-head'
import { type DelegatedAudienceChange, decideAudience, type GroupDescriber } from './delegated-audience'
import type { Descriptor } from './delegated-audience-plan'
import { readState } from './delegated-audience-state'
import { type DelegatedAudience, present, type ShownGroup } from './delegated-audience-view'
import { prepareDelegatedGrants } from './delegated-grants'
import { requireShareLinkRoom } from './new-share-link'

// What a version 2 change would do, for the person to confirm. It writes nothing and promises nothing: the
// change is decided again, on new facts, when it is submitted.
export type AudiencePreview = {
  audience: DelegatedAudience
  visibility: Visibility
  internalAccess: InternalAccess
  // False when the change names no group: they all stay, and none was described.
  namesGroups: boolean
  removed: string[]
  written: (ShownGroup & { access: ArtefactAccess })[]
  activeLinks: number
}

export async function previewDelegatedAudience(
  runtime: Runtime,
  actor: ContextualProjection,
  describer: GroupDescriber | null,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId?: string,
): Promise<AudiencePreview> {
  const { current, described, decided, ...asked } = await decideAudience(
    runtime,
    actor,
    describer,
    slug,
    change,
    expectedId,
  )
  const db = runtime.env.DB
  // The limits the write itself applies, so that no review offers what cannot be written.
  prepareDelegatedGrants(decided.writes)
  if (change.shareLink) await requireShareLinkRoom(db, current.id)
  // The description took time: only who is still a Manager of this document sees its audience.
  await readState(db, actor, slug, current.id)
  const links = 'SELECT count(*) AS active FROM share_links WHERE artefact_id = ? AND revoked_at IS NULL'
  return {
    audience: await present(runtime, actor, current, described),
    visibility: asked.visibility ?? current.visibility,
    internalAccess: asked.internalAccess ?? current.internalAccess,
    namesGroups: asked.namesGroups,
    removed: decided.removed,
    written: decided.writes.map(({ reference, affiliation, access }) => {
      // Only a group shown to this Manager is ever written.
      const { label, kind } = described.get(reference) as Extract<Descriptor, { discoverable: true }>
      return { reference, label, kind, affiliation, access }
    }),
    activeLinks: (await db.prepare(links).bind(current.id).first<number>('active')) ?? 0,
  }
}
