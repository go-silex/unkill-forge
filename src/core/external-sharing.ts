import type { Config } from '../config'
import {
  type Actor,
  externalSharingSql,
  isContextual,
  isDelegated,
  opensExternally,
} from './actor-projection'
import { type InternalAccess, rankSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { resolveGroupGrantsSql } from './artefact-grants'
import type { Visibility } from './artefact-head'
import { diagnostic } from './artefact-head'
import type { GroupStatus } from './group-metadata'
import type { Affiliation, Member } from './index'

// The one decision of restricted external sharing (ADR-0003, spec §6). With the deployment setting
// off it adds nothing, and the ordinary checks alone decide. With it on, a mutation that opens a new
// external route also needs `can_open_external(actor)` from the actor projection, read in the
// mutation's own batch: standalone, live membership of the designated group; delegated, the
// operation's `external_sharing` fact. Each channel is compared on its own with the live artefact,
// so an exposed artefact authorizes no other route and replacing group A with group B opens B.
// A route that already exists is never checked again.
//
// Contract version 2 has no such capability but separate powers by context, which decide nothing here
// yet: whatever the setting, its actors open no new route on an existing artefact, internal access
// included (go-silex/unkill-forge#348).
//
// The guard writes nothing: refused, it aborts the whole batch, so neither the operation nor its
// audit entries, revision, link or attribution reference remain. The operation's own audit entries,
// and in delegated mode its lookup entry with the outcome, record the decision.

// What the operation requests, as its batch will write it.
export type Opening = {
  // The visibility it sets; only `public` over a non-public artefact opens a route.
  visibility?: Visibility | null
  // The internal access it sets, which opens a route only under contract version 2, when it is raised.
  internalAccess?: InternalAccess | null
  // The prepared local grant list; an external group without a grant opens a route, whatever the
  // other grants, and a kept grant opens none, even to an archived group.
  localGroups?: string | null
  // The prepared delegated grant writes of `instance`; a reference keeps the affiliation it was
  // granted with, so only a new external reference opens a route.
  delegatedGroups?: { instance: string; writes: string }
  // A new share link, or a short link that its compare-and-set write moves to a share link it did not
  // target. The caller places the guard after that write, so the ordinary refusal comes first.
  link?: boolean
  // A restore from trash in this batch: every route the artefact still holds resumes, public
  // visibility, grants to external groups, active share links and the short links to them. A local
  // archived group opens nothing. An application group counts whatever its state, which Forge does not
  // know without asking: the restore also covers the groups the actor cannot see. Under contract version 2
  // internal access and grants to internal groups are routes like the others.
  restore?: true
}

function predicates(actor: Actor, opening: Opening, bind: (value: unknown) => string) {
  const opened: string[] = []
  if (opening.visibility === 'public') opened.push(`a.visibility <> 'public'`)
  if (opening.internalAccess != null && isContextual(actor))
    opened.push(`${rankSql(bind(opening.internalAccess))} > ${rankSql('a.internal_access')}`)
  if (opening.localGroups != null)
    opened.push(
      'EXISTS (SELECT 1 '.concat(
        resolveGroupGrantsSql(bind(opening.localGroups)),
        ` WHERE g.affiliation = 'external' AND NOT EXISTS (SELECT 1 FROM artefact_grants held
          WHERE held.artefact_id = a.id AND held.group_id = g.id))`,
      ),
    )
  if (opening.delegatedGroups) {
    const { instance, writes } = opening.delegatedGroups
    opened.push(`EXISTS (SELECT 1 FROM json_each(${bind(writes)}) w
      WHERE json_extract(w.value, '$.affiliation') = 'external' AND NOT EXISTS (
        SELECT 1 FROM artefact_grants held WHERE held.artefact_id = a.id AND held.group_id IS NULL
          AND held.delegated_instance = ${bind(instance)}
          AND held.delegated_group = json_extract(w.value, '$.reference')))`)
  }
  if (opening.link) opened.push('1')
  if (opening.restore) {
    const external = isDelegated(actor)
      ? `FROM artefact_grants held WHERE held.artefact_id = a.id AND held.group_id IS NULL
        AND held.delegated_instance = ${bind(actor.delegated.instance)}${isContextual(actor) ? '' : " AND held.delegated_affiliation = 'external'"}`
      : `FROM artefact_grants held JOIN groups g ON g.id = held.group_id
        WHERE held.artefact_id = a.id AND g.affiliation = 'external' AND g.status = 'active'`
    opened.push(`a.deleted_at IS NULL AND (a.visibility = 'public'${isContextual(actor) ? " OR a.internal_access <> 'none'" : ''}
      OR EXISTS (SELECT 1 ${external})
      OR EXISTS (SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL))`)
  }
  return opened
}

// The rows that refuse the operation on `artefactId`, one at most, or null when nothing it requests
// can need the capability; without an artefact, such as a short link to another URL, nothing is
// shared. An artefact the operation creates has no row yet, so it holds no route.
function refusal(
  { externalSharing: policy }: Pick<Config, 'externalSharing'>,
  actor: Actor,
  artefactId: string | null,
  opening: Opening,
) {
  if ((!policy.restricted && !isContextual(actor)) || artefactId === null) return null
  if (isDelegated(actor) && opensExternally(actor)) return null
  const values: unknown[] = [artefactId]
  const bind = (value: unknown) => `?${values.push(value)}`
  const opened = predicates(actor, opening, bind)
  if (!opened.length) return null
  const capable = isDelegated(actor)
    ? '0'
    : externalSharingSql(actor, bind(actor.id), bind(policy.restricted ? (policy.group ?? null) : null))
  const rows = 'FROM (SELECT ?1 AS id) x LEFT JOIN artefacts a ON a.id = x.id WHERE NOT '.concat(
    capable,
    ' AND (',
    opened.map((predicate) => `(${predicate})`).join(' OR '),
    ')',
  )
  return { rows, values }
}

// The guard in the operation's batch, the decision itself. It must not separate a mutation from an
// entry that reads `changes()`. Only a refusal selects a row, and its NULL action aborts the batch.
export function externalOpeningGuard(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  artefactId: string | null,
  opening: Opening,
): D1PreparedStatement | null {
  const refused = refusal(config, actor, artefactId, opening)
  if (!refused) return null
  return db
    .prepare(
      `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      SELECT x.id, 0, NULL, NULL, x.id, '{}' `.concat(refused.rows),
    )
    .bind(...refused.values)
}

// The same decision read before an effect outside the batch, such as staging blobs, so a refused
// operation stores nothing. The guard in the batch still decides with what holds at the write.
export async function requireExternalOpening(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  artefactId: string | null,
  opening: Opening,
) {
  const refused = refusal(config, actor, artefactId, opening)
  if (
    refused &&
    (await db
      .prepare('SELECT 1 '.concat(refused.rows))
      .bind(...refused.values)
      .first())
  )
    throw new ExternalSharingError()
}

export class ExternalSharingError extends ArtefactError {
  constructor() {
    super(
      'forbidden',
      'Opening new external access needs the External sharing capability. No artefact, access or link was changed; retry without new public visibility, external groups, share links or short links to share links.',
    )
  }
}

// Whether a batch failed on the guard; the caller reports its ordinary refusal first.
export function refusedOpening(error: unknown) {
  return /NOT NULL constraint failed: audit_log\.action\b/.test(diagnostic(error))
}

// What the interface explains before an action, from the same capability the guard reads. It authorizes
// nothing: the guard decides again at the write. Null with the restriction off.
export async function externalSharingCapability(
  db: D1Database,
  { externalSharing: policy }: Pick<Config, 'externalSharing'>,
  actor: Actor,
): Promise<boolean | null> {
  if (isContextual(actor)) return false
  if (!policy.restricted) return null
  if (isDelegated(actor)) return opensExternally(actor)
  const capable = await db
    .prepare('SELECT 1 WHERE '.concat(externalSharingSql(actor, '?1', '?2')))
    .bind(actor.id, policy.group ?? null)
    .first()
  return capable !== null
}

export type DesignatedGroup = {
  slug: string
  name: string
  affiliation: Affiliation
  status: GroupStatus
  // The members who hold the capability now, by the same rule as the guard.
  holders: number
}

// The standalone designated group, for the administrators who manage it; null if unset or missing.
export async function designatedSharingGroup(
  db: D1Database,
  groupId: string | undefined,
  admin: Member,
): Promise<DesignatedGroup | null> {
  if (groupId === undefined) return null
  return db
    .prepare(
      'SELECT g.slug, g.name, g.affiliation, g.status, (SELECT count(*) FROM members m WHERE '.concat(
        externalSharingSql(admin, 'm.id', '?1'),
        ') AS holders FROM groups g WHERE g.id = ?1',
      ),
    )
    .bind(groupId)
    .first<DesignatedGroup>()
}
