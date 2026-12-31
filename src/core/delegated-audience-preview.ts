import type { Runtime } from '../config'
import type { DelegatedProjection } from './actor-projection'
import type { ArtefactAccess } from './artefact-access'
import type { Visibility } from './artefact-head'
import { type DelegatedAudienceChange, decideAudience, type GroupDescriber } from './delegated-audience'
import type { Descriptor } from './delegated-audience-plan'
import { type DelegatedAudience, present, type ShownGroup } from './delegated-audience-view'
import { prepareDelegatedGrants } from './delegated-grants'
import { maxActiveShareLinks, ShareLinkLimitError } from './new-share-link'
import { reviewLinks } from './reviewed-links'

// What a change of access would do, for the person to confirm. It writes nothing and promises nothing: the
// change is decided again, on new facts, when it is submitted.
export type AudiencePreview = {
  audience: DelegatedAudience
  visibility: Visibility
  // Null for a document without a context, whose ranks nobody inherits.
  inheritsAccess: boolean | null
  // False when the change names no group: they all stay, and none was described.
  namesGroups: boolean
  removed: string[]
  written: (ShownGroup & { access: ArtefactAccess })[]
  activeLinks: number
  linksMark: string
  grantsVersion: number
}

export function previewDelegatedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber | null,
  slug: string,
  change: DelegatedAudienceChange,
  expectedId?: string,
): Promise<AudiencePreview> {
  return decideAudience(runtime, actor, describer, slug, change, expectedId, async (decision) => {
    const { current, described, decided, ...asked } = decision
    // The limits the write itself applies, so that no review offers what cannot be written.
    prepareDelegatedGrants(decided.writes)
    const { activeLinks, linksMark } = await reviewLinks(runtime.env.DB, current.id)
    if (change.shareLink && activeLinks >= maxActiveShareLinks) throw new ShareLinkLimitError()
    return {
      audience: await present(runtime, actor, current, described),
      visibility: asked.visibility ?? current.visibility,
      inheritsAccess: current.context === null ? null : (change.inheritsAccess ?? !!current.inheritsAccess),
      namesGroups: asked.namesGroups,
      removed: decided.removed,
      written: decided.writes.map(({ reference, affiliation, access }) => {
        // Only a group shown to this Manager is ever written.
        const { label, kind } = described.get(reference) as Extract<Descriptor, { discoverable: true }>
        return { reference, label, kind, affiliation, access }
      }),
      activeLinks,
      linksMark,
      grantsVersion: current.version,
    }
  })
}
