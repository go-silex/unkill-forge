import { base64url } from 'jose'
import type { Config } from '../config'
import type { Description } from './actor-confirmation'
import type { ArtefactAccess, InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { GroupGrantWriteError, maxGroupGrants } from './artefact-grants'
import type { DelegatedGrant } from './delegated-grants'
import type { Affiliation } from './index'

// The decision of a delegated audience change (#319), given the stored grants and this operation's
// description of them. `delegated-audience.ts` reads, describes and writes; this module decides.

// One stored grant to an application group reference, with what makes it the same grant.
export type StoredGrant = {
  reference: string
  affiliation: Affiliation
  access: ArtefactAccess
  grantedBy: string
  grantedAt: number
}
export type Descriptor = Extract<Description, { outcome: 'described' }>['groups'][number]
export type Binding = { instance: string; actorId: string; artefactId: string }
export type RequestedChange = {
  // The complete list of visible grants to keep; omitted visible grants are removed. Hidden grants are
  // never named here and stay unless `removeHidden` confirms them.
  groups?: { reference: string; access: ArtefactAccess }[]
  removeHidden?: string
}
export type Plan = {
  removed: string[]
  writes: DelegatedGrant[]
  before: StoredGrant[]
  hidden: StoredGrant[]
}

// Every stored reference was described in this operation, so each grant has its descriptor.
export function classify(grants: StoredGrant[], described: Map<string, Descriptor>) {
  const visible: [StoredGrant, Extract<Descriptor, { discoverable: true }>][] = []
  const hidden: StoredGrant[] = []
  const summary = { active: 0, inactive: 0 }
  for (const grant of grants) {
    const descriptor = described.get(grant.reference) as Descriptor
    if (descriptor.discoverable) visible.push([grant, descriptor])
    else {
      hidden.push(grant)
      summary[descriptor.active ? 'active' : 'inactive'] += 1
    }
  }
  return { visible, hidden, summary }
}

// The confirmation of a collective removal is a MAC over the exact hidden grants presented for one
// artefact to one actor (the attribution reference of the person, whom an agent represents). It names
// no reference, so a caller can neither choose a subset nor learn what is hidden; a grant added,
// replaced, removed or no longer hidden since the presentation makes it stale. Nothing is stored.
const encoder = new TextEncoder()
const keys = new WeakMap<Config, Promise<CryptoKey>>()

function key(config: Config) {
  let value = keys.get(config)
  if (!value) {
    value = crypto.subtle.importKey(
      'raw',
      encoder.encode(config.cookieKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    )
    keys.set(config, value)
  }
  return value
}

function message({ instance, actorId, artefactId }: Binding, hidden: readonly StoredGrant[]) {
  const grants = hidden.map((grant) => [
    grant.reference,
    grant.affiliation,
    grant.access,
    grant.grantedBy,
    grant.grantedAt,
  ])
  return encoder.encode(JSON.stringify(['forge:hidden-grants:v1', instance, actorId, artefactId, grants]))
}

export async function hiddenConfirmation(config: Config, binding: Binding, hidden: readonly StoredGrant[]) {
  if (!hidden.length) return null
  const signature = await crypto.subtle.sign('HMAC', await key(config), message(binding, hidden))
  return base64url.encode(new Uint8Array(signature))
}

async function confirmsHidden(config: Config, binding: Binding, hidden: StoredGrant[], confirmation: string) {
  if (!hidden.length || !/^[A-Za-z0-9_-]{43}$/.test(confirmation)) return false
  const signature = base64url.decode(confirmation) as Uint8Array<ArrayBuffer>
  return crypto.subtle.verify('HMAC', await key(config), signature, message(binding, hidden))
}

export async function plan(
  config: Config,
  binding: Binding,
  grants: StoredGrant[],
  described: Map<string, Descriptor>,
  { groups: requested, removeHidden }: RequestedChange,
): Promise<Plan> {
  const { visible, hidden } = classify(grants, described)
  if (removeHidden !== undefined && !(await confirmsHidden(config, binding, hidden, removeHidden)))
    throw new ArtefactError('conflict', 'The hidden grants changed. Review the audience again.')
  const removed = removeHidden === undefined ? [] : hidden.map(({ reference }) => reference)
  const writes: DelegatedGrant[] = []
  if (requested !== undefined) {
    const kept = new Set(requested.map(({ reference }) => reference))
    for (const [{ reference }] of visible) if (!kept.has(reference)) removed.push(reference)
    const existing = new Map(grants.map((grant) => [grant.reference, grant]))
    let added = 0
    for (const { reference, access } of requested) {
      const descriptor = described.get(reference) as Descriptor
      const previous = existing.get(reference)
      // A hidden group gets no new grant and no role change, not even the one it holds.
      if (!descriptor.discoverable) throw new GroupGrantWriteError()
      if (previous?.access === access) continue
      if (!descriptor.active) throw new GroupGrantWriteError()
      if (!previous) added += 1
      // A recipient keeps the affiliation recorded when it was first granted.
      writes.push({ reference, access, affiliation: previous?.affiliation ?? descriptor.affiliation })
    }
    if (grants.length - removed.length + added > maxGroupGrants)
      throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
  }
  return { removed, writes, before: visible.map(([grant]) => grant), hidden }
}

// The audit entry names only visible references and roles; hidden grants appear as counts.
export function auditDetail(
  internalAccess: { before: InternalAccess; after: InternalAccess },
  { removed, writes, before, hidden }: Plan,
) {
  const gone = new Set(removed)
  const after = new Map(
    before.flatMap(({ reference, access }) => (gone.has(reference) ? [] : [[reference, access]])),
  )
  for (const { reference, access } of writes) after.set(reference, access)
  const list = (entries: Iterable<[string, ArtefactAccess]>) =>
    [...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([reference, access]) => ({ reference, access }))
  return {
    before: {
      internalAccess: internalAccess.before,
      groups: list(before.map(({ reference, access }) => [reference, access])),
      hiddenGroups: hidden.length,
    },
    after: {
      internalAccess: internalAccess.after,
      groups: list(after),
      hiddenGroups: hidden.filter(({ reference }) => !gone.has(reference)).length,
    },
  }
}
