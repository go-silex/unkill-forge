import type { Runtime } from '../src/config'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { type GroupDescriber, setDelegatedAudience } from '../src/core/delegated-audience'
import { StaleAudience } from '../src/core/delegated-audience-plan'
import type { OfferedAudience } from '../src/core/delegated-audience-view'

// The audience a Manager confirms before changing groups: the one that the refusal of a change without a
// presentation carries. `choice` is a group they would add.
export async function presentedAudience(
  runtime: Runtime,
  actor: DelegatedProjection,
  describer: GroupDescriber,
  slug: string,
  choice?: string,
): Promise<OfferedAudience> {
  const groups = choice === undefined ? [] : [{ reference: choice, access: 'reader' as const }]
  try {
    await setDelegatedAudience(runtime, actor, describer, slug, { groups })
  } catch (error) {
    if (error instanceof StaleAudience && error.current) return error.current as OfferedAudience
    throw error
  }
  throw new Error('A change of groups requires a presentation')
}
