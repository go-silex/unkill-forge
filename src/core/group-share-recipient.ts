import type { Runtime } from '../config'
import { type DelegatedProjection, isDelegated } from './actor-projection'
import { requireMember } from './artefact-access'
import { setAudience } from './artefact-audience'
import { ArtefactError, IdentityRefusal } from './artefact-error'
import { GroupGrantWriteError } from './artefact-grants'
import type { ArtefactDetails } from './artefact-queries'
import { type GroupDescriber, setDelegatedAudience } from './delegated-audience'
import { type Descriptor, StaleAudience } from './delegated-audience-plan'
import { previewDelegatedAudience } from './delegated-audience-preview'
import { readState } from './delegated-audience-state'
import type { OfferedAudience } from './delegated-audience-view'
import { requireExternalOpening } from './external-sharing'
import { describeByReference } from './group-query'
import type { Member } from './index'
import type { OperationContext } from './operation'
import { maxDescribedGroups } from './provider-client'

// How the documents of one group share stand towards their recipient, a group of this instance or one of the
// application (`group-share.ts`). The owner of the audience takes each decision.

export const maxSharedDocuments = 20

export type ChosenDocument = { id: string; slug: string }
// What a review showed of a document: its version and its grants. The confirmation is held to both.
export type ReviewedDocument = ChosenDocument & { updatedAt: number; grants: string }
// `apart`: the document needs a decision of its own, in another context or with too many groups to describe.
// `moved`: the folder no longer lists it.
export type ShareRefusal = 'changed' | 'moved' | 'not_allowed' | 'group' | 'apart' | 'failed'
export type Refused = { status: 'refused'; reason: ShareRefusal }
// How one document stands towards the group: null when the group already reads it.
type Standing = {
  grants: string
  share: (reviewed: ReviewedDocument) => Promise<{ changed: boolean }>
} | null
type Recipient = {
  // As this actor may know it.
  name: string | null
  standing: (document: ArtefactDetails) => Promise<Standing>
}

export class RefusedShare extends Error {
  constructor(readonly reason: ShareRefusal) {
    super(reason)
  }
}

// An identity that ended stops the whole operation. Any other failure is the answer for its document, so the
// documents already shared are always reported.
export function refused(error: unknown): Refused {
  if (error instanceof IdentityRefusal) throw error
  const reason = (): ShareRefusal => {
    if (error instanceof RefusedShare) return error.reason
    if (error instanceof GroupGrantWriteError) return 'group'
    if (!(error instanceof ArtefactError)) {
      console.error('Forge group share failed', error instanceof Error ? error.name : 'unknown')
      return 'failed'
    }
    if (error.code === 'conflict') return 'changed'
    return error.code === 'invalid_input' ? 'group' : 'not_allowed'
  }
  return { status: 'refused', reason: reason() }
}

export const localGroup = (db: D1Database, id: string) =>
  db
    .prepare("SELECT slug, name FROM groups WHERE id = ? AND status = 'active' AND affiliation = 'external'")
    .bind(id)
    .first<{ slug: string; name: string }>()

async function localRecipient(runtime: Runtime, member: Member, groupId: string): Promise<Recipient> {
  const { DB: db } = runtime.env
  const group = await localGroup(db, groupId)
  return {
    name: group?.name ?? null,
    async standing({ id, slug, groups, grantSnapshot }) {
      if (!group) throw new RefusedShare('group')
      if (groups.some((grant) => grant.group === group.slug)) return null
      const added = { group: group.slug, access: 'reader' as const, expectedGroupId: groupId }
      const next = [...groups.map(({ group, access }) => ({ group, access })), added]
      await requireExternalOpening(db, runtime.config, member, id, { localGroups: JSON.stringify(next) })
      return {
        grants: grantSnapshot ?? '',
        share: ({ updatedAt, grants }) =>
          setAudience(runtime, member, slug, { groups: next, grantSnapshot: grants, updatedAt }, id),
      }
    },
  }
}

// The one description an operation may ask, for every document of its context; each decision then
// reads its own groups from it. `apart` holds the documents it cannot cover.
async function describeTogether(
  { env: { DB: db } }: Runtime,
  actor: DelegatedProjection,
  { groups, context }: OperationContext,
  reference: string,
  documents: ChosenDocument[],
) {
  const apart = new Set<string>()
  let refs = new Set([reference])
  for (const { id, slug } of documents) {
    try {
      const state = await readState(db, actor, slug, id)
      const wanted = new Set([...refs, ...state.stored.map((grant) => grant.reference)])
      if (state.context !== context || wanted.size > maxDescribedGroups) apart.add(id)
      else refs = wanted
    } catch (error) {
      // The decision on this document says why.
      refused(error)
    }
  }
  const described: Map<string, Descriptor> = context
    ? await describeByReference(groups, [...refs])
    : new Map()
  const describer: GroupDescriber = {
    async describe(wanted) {
      const found = wanted.flatMap((ref) => described.get(ref) ?? [])
      // A group granted since then was not described.
      if (found.length !== wanted.length) throw new RefusedShare('changed')
      return { outcome: 'described', groups: found }
    },
  }
  const recipient = described.get(reference)
  // Only an active external group this actor may see: the application, not the folder, says what the group is.
  const external =
    recipient?.discoverable && recipient.active && recipient.affiliation === 'external' ? recipient : null
  return { apart, describer, external }
}

async function delegatedRecipient(
  runtime: Runtime,
  actor: DelegatedProjection,
  operation: OperationContext,
  reference: string,
  documents: ChosenDocument[],
): Promise<Recipient> {
  const { apart, describer, external } = await describeTogether(
    runtime,
    actor,
    operation,
    reference,
    documents,
  )
  const added = { reference, access: 'reader' as const }
  // Without a presentation, a change of groups is always refused with the current audience.
  const offered = async ({ id, slug }: ChosenDocument) => {
    try {
      await previewDelegatedAudience(runtime, actor, describer, slug, { groups: [added] }, id)
    } catch (error) {
      if (error instanceof StaleAudience && error.current) return error.current as OfferedAudience
      throw error
    }
    throw new Error('A change of groups requires a presentation')
  }
  return {
    name: external?.label ?? null,
    async standing({ id, slug }) {
      if (apart.has(id)) throw new RefusedShare('apart')
      if (!external) throw new RefusedShare('group')
      const { groups, presentation, choiceLost, powerMissing } = await offered({ id, slug })
      if (groups.some((grant) => grant.reference === reference)) return null
      if (choiceLost) throw new RefusedShare(powerMissing ? 'not_allowed' : 'group')
      const kept = groups.map(({ reference, access }) => ({ reference, access }))
      return {
        grants: presentation,
        share: ({ updatedAt, grants }) =>
          setDelegatedAudience(
            runtime,
            actor,
            describer,
            slug,
            { groups: [...kept, added], presentation: grants, from: { updatedAt } },
            id,
          ),
      }
    },
  }
}

// `group`: a local ID, or the application's reference.
export function openRecipient(
  runtime: Runtime,
  operation: OperationContext,
  group: string,
  documents: ChosenDocument[],
) {
  const { actor } = operation
  requireMember(actor, 'internal')
  const distinct = new Set(documents.map(({ id }) => id)).size
  if (!distinct || distinct !== documents.length || distinct > maxSharedDocuments)
    throw new ArtefactError('invalid_input', `Choose 1 to ${maxSharedDocuments} different documents`)
  return isDelegated(actor)
    ? delegatedRecipient(runtime, actor, operation, group, documents)
    : localRecipient(runtime, actor, group)
}
