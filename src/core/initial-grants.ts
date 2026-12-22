import type { ArtefactAccess } from './artefact-access'
import { GroupGrantWriteError } from './artefact-grants'
import { type Descriptor, mayReceive } from './delegated-audience-plan'
import { checkRequestedGrants, prepareDelegatedGrants } from './delegated-grants'
import { describeByReference } from './group-query'
import type { GroupQuery } from './provider-client'

// The explicit grants of an artefact being created, decided on one description in the operation's
// context and prepared for `upsertDelegatedGrants` in the batch that creates it. A new artefact has
// no grant to present, keep or remove, so every group is a new recipient. It checks the recipients only:
// the right to create and the power to open an external route belong to the caller.
export async function initialGrants(
  query: Pick<GroupQuery, 'describe'>,
  requested: { reference: string; access: ArtefactAccess }[],
): Promise<string> {
  checkRequestedGrants(requested)
  const described = await describeByReference(
    query,
    requested.map(({ reference }) => reference),
  )
  const grants = requested.map(({ reference, access }) => {
    const descriptor = described.get(reference) as Descriptor
    if (!mayReceive(descriptor)) throw new GroupGrantWriteError()
    return { reference, access, affiliation: descriptor.affiliation }
  })
  return prepareDelegatedGrants(grants)
}
