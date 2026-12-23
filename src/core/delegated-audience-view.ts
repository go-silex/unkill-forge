import type { Runtime } from '../config'
import type { DelegatedProjection } from './actor-projection'
import { type ArtefactAccess, type InternalAccess, shownInternalAccess } from './artefact-access'
import { type AudiencePreset, audiencePreset } from './artefact-grants'
import type { Visibility } from './artefact-head'
import type { RecipientRefusal } from './contextual-opening'
import { classify, type Descriptor, mayReceive, presentation } from './delegated-audience-plan'
import type { State } from './delegated-audience-state'
import type { Affiliation } from './index'

// What a Manager is shown of a delegated audience: the grants of the groups the application lets them
// discover, a count of the others, and the presentation that confirms exactly that view.

export type ShownGroup = { reference: string; label: string; kind: string; affiliation: Affiliation }
type VisibleGrant = ShownGroup & { active: boolean; access: ArtefactAccess }
export type DelegatedAudience = {
  visibility: Visibility
  // Absent under contract version 3: a document has no collective level.
  internalAccess?: InternalAccess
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
  // Contextual versions only: the choice is refused for the actor's own missing power, not for the group.
  powerMissing?: true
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
  const { visibility } = current
  const internalAccess = shownInternalAccess(actor, current.internalAccess)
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

// `audience` with what became of the group chosen for it.
export function withChoice(
  audience: DelegatedAudience,
  described: Map<string, Descriptor>,
  choice: string | undefined,
  refusal: RecipientRefusal | null = null,
): OfferedAudience {
  if (choice === undefined || audience.groups.some(({ reference }) => reference === choice))
    return { ...audience, choiceLost: false }
  // A stored grant that is not visible is hidden, so it is never offered either.
  const group = described.get(choice) as Descriptor
  if (refusal === 'power_missing') return { ...audience, choiceLost: true, powerMissing: true }
  if (refusal || !mayReceive(group)) return { ...audience, choiceLost: true }
  const { label, kind, affiliation } = group
  return { ...audience, offered: { reference: choice, label, kind, affiliation }, choiceLost: false }
}
