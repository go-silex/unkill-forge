import type { Runtime } from '../config'
import type { DelegatedProjection } from './actor-projection'
import type { ArtefactAccess, InternalAccess } from './artefact-access'
import { type AudiencePreset, audiencePreset } from './artefact-grants'
import type { Visibility } from './artefact-head'
import { classify, type Descriptor, presentation } from './delegated-audience-plan'
import type { State } from './delegated-audience-state'
import type { Affiliation } from './index'

// What a Manager is shown of a delegated audience: the grants of the groups the application lets them
// discover, a count of the others, and the presentation that confirms exactly that view.

type ShownGroup = { reference: string; label: string; kind: string; affiliation: Affiliation }
type VisibleGrant = ShownGroup & { active: boolean; access: ArtefactAccess }
export type DelegatedAudience = {
  visibility: Visibility
  internalAccess: InternalAccess
  // Counts every grant of the instance, so hidden grants alone still make a Groups audience.
  preset: AudiencePreset
  groups: VisibleGrant[]
  hidden: { active: number; inactive: number }
  // Pass it back with a change of grants; it confirms what this view showed, hidden grants included.
  presentation: string
}
// A group chosen for this audience but not granted yet, as the application describes it now. A choice is
// no authorization: only a group that may become a recipient is offered, and any other choice is
// reported without saying why, since it may hold a hidden grant.
export type OfferedAudience = DelegatedAudience & {
  offered?: ShownGroup
  choiceLost: boolean
}

export function binding(actor: DelegatedProjection, { id, version }: State) {
  return { identity: actor.delegated.identity, artefactId: id, version }
}

export async function present(
  { config }: Runtime,
  actor: DelegatedProjection,
  current: State,
  described: Map<string, Descriptor>,
): Promise<DelegatedAudience> {
  const classified = classify(current.stored, described)
  const { visible, summary } = classified
  const { visibility, internalAccess } = current
  return {
    visibility,
    internalAccess,
    preset: audiencePreset({ visibility, internalAccess, hasGroups: current.stored.length > 0 }),
    groups: visible.map(([{ reference, affiliation, access }, { label, kind, active }]) => ({
      reference,
      label,
      kind,
      affiliation,
      active,
      access,
    })),
    hidden: summary,
    presentation: await presentation(config, binding(actor, current), classified),
  }
}
