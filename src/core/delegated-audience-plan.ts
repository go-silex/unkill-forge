import { base64url } from 'jose'
import type { Config } from '../config'
import type { Description } from './actor-confirmation'
import type { ArtefactAccess, InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { GroupGrantWriteError, maxGroupGrants } from './artefact-grants'
import { type DelegatedGrant, prepareDelegatedGrants } from './delegated-grants'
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
export type Binding = { identity: string; artefactId: string; version: number }
export type RequestedChange = {
  // The complete list of visible grants to keep; omitted visible grants are removed. Hidden grants are
  // never named here and stay unless `removeHidden` asks to remove all of them.
  groups?: { reference: string; access: ArtefactAccess }[]
  removeHidden?: true
  // The visible grants a form asks to remove. When present, a visible grant that is neither kept nor
  // named here refuses the change, so a form that lost a row never removes that grant.
  removed?: string[]
  // The `presentation` of the audience this change was decided on; required to change grants.
  presentation?: string
}
// A grant change confirmed on another audience than the current one. Under a contextual contract no read
// presents an audience to change (§9), so the refusal carries the current one.
export class StaleAudience<T = unknown> extends ArtefactError {
  constructor(
    readonly current?: T,
    // The document's context, read with that audience.
    readonly context: string | null = null,
  ) {
    super('conflict', 'The audience changed. Review it again.')
  }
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

// Whether a group may become a new recipient: visible to this actor, active and, under contract version
// 2, eligible in the context of the description. A group the actor may see is not always one they may
// add. An existing grant never needs it (contextual-authority-v2 §4, S8).
export function mayReceive(
  descriptor: Descriptor,
): descriptor is Extract<Descriptor, { discoverable: true }> {
  return descriptor.discoverable && descriptor.active && descriptor.eligible !== false
}

// A presentation is a MAC over the grants shown for one artefact to one acting identity, each with what
// makes it the same grant and whether it was shown or hidden. A grant change must carry it, so a
// visible edit removes only grants the caller saw as visible, and a collective removal confirms
// exactly the hidden grants presented. It names no reference: a caller can neither choose a subset nor
// learn what is hidden. Any grant added, replaced, removed, shown or hidden since then makes it stale,
// including a grant recreated with equal values at an equal time: the version counts committed changes.
// Nothing is stored.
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

type Classified = ReturnType<typeof classify>

function message({ identity, artefactId, version }: Binding, { visible, hidden }: Classified) {
  const tuple = (grant: StoredGrant) => [
    grant.reference,
    grant.affiliation,
    grant.access,
    grant.grantedBy,
    grant.grantedAt,
  ]
  const shown = visible.map(([grant]) => tuple(grant))
  const payload = ['forge:delegated-audience:v2', identity, artefactId, version, shown, hidden.map(tuple)]
  return encoder.encode(JSON.stringify(payload))
}

export async function presentation(config: Config, binding: Binding, classified: Classified) {
  const signature = await crypto.subtle.sign('HMAC', await key(config), message(binding, classified))
  return base64url.encode(new Uint8Array(signature))
}

async function presented(config: Config, binding: Binding, classified: Classified, token = '') {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false
  const signature = base64url.decode(token) as Uint8Array<ArrayBuffer>
  return crypto.subtle.verify('HMAC', await key(config), signature, message(binding, classified))
}

export async function plan(
  config: Config,
  binding: Binding,
  grants: StoredGrant[],
  described: Map<string, Descriptor>,
  { groups: requested, removeHidden, removed: named, presentation: token }: RequestedChange,
  // The caller's own check of the groups not granted yet: after the presentation, before any eligibility.
  checkAdded: (added: Descriptor[]) => void = () => {},
): Promise<Plan> {
  const classified = classify(grants, described)
  const { visible, hidden } = classified
  if ((requested !== undefined || removeHidden) && !(await presented(config, binding, classified, token)))
    throw new StaleAudience()
  const removed = removeHidden ? hidden.map(({ reference }) => reference) : []
  const writes: DelegatedGrant[] = []
  if (requested !== undefined) {
    const kept = new Set(requested.map(({ reference }) => reference))
    for (const [{ reference }] of visible) {
      if (kept.has(reference)) continue
      if (named && !named.includes(reference))
        throw new ArtefactError(
          'invalid_input',
          'The change does not say what happens to every visible grant',
        )
      removed.push(reference)
    }
    const existing = new Map(grants.map((grant) => [grant.reference, grant]))
    const targets = requested.filter(({ reference }) => !existing.has(reference))
    checkAdded(targets.map(({ reference }) => described.get(reference) as Descriptor))
    for (const { reference, access } of requested) {
      const descriptor = described.get(reference) as Descriptor
      const previous = existing.get(reference)
      // A hidden group gets no new grant and no role change, not even the one it holds.
      if (!descriptor.discoverable) throw new GroupGrantWriteError()
      if (previous?.access === access) continue
      if (previous ? !descriptor.active : !mayReceive(descriptor)) throw new GroupGrantWriteError()
      // A recipient keeps the affiliation recorded when it was first granted.
      writes.push({ reference, access, affiliation: previous?.affiliation ?? descriptor.affiliation })
    }
    if (grants.length - removed.length + targets.length > maxGroupGrants)
      throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
  }
  return { removed, writes, before: visible.map(([grant]) => grant), hidden }
}

// The explicit grants of an artefact being created, prepared for `upsertDelegatedGrants` in the batch
// that creates it. It has no grant to present, keep or remove, so every group is a new recipient. The
// caller checks the shape of the request (`checkRequestedGrants`), describes it once
// (`describeByReference`), then checks its own powers on that whole description before this call: a
// missing power is refused before any eligibility (contextual-authority-v2 §6.3).
export function planInitialGrants(
  requested: { reference: string; access: ArtefactAccess }[],
  described: Map<string, Descriptor>,
): string {
  const grants = requested.map(({ reference, access }) => {
    const descriptor = described.get(reference) as Descriptor
    if (!mayReceive(descriptor)) throw new GroupGrantWriteError()
    return { reference, access, affiliation: descriptor.affiliation }
  })
  return prepareDelegatedGrants(grants)
}

// The audit entry names only visible references and roles; hidden grants appear as counts. A change
// of grants always makes `before` and `after` differ, which is what the grant version counts.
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
