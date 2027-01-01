import type { Config } from '../config'
import { type Actor, externalSharingSql, isDelegated } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { resolveGroupGrantsSql } from './artefact-grants'
import type { Visibility } from './artefact-head'
import { diagnostic } from './artefact-head'
import { openingRefusalSql } from './context-powers'
import { ContextRefusal } from './creation-context'
import type { GroupStatus } from './group-metadata'
import { describeByReference } from './group-query'
import type { Affiliation } from './index'
import type { GroupQuery } from './provider-client'

// The one decision about opening a route. Standalone it is restricted external sharing (ADR-0003, spec
// §6). With the deployment setting off it adds nothing, and the ordinary checks alone decide. With it on,
// a mutation that opens a new external route also needs live membership of the designated group, read in
// the mutation's own batch. Each channel is compared on its own with the live artefact, so an exposed
// artefact authorizes no other route and replacing group A with group B opens B. A route that already
// exists is never checked again.
//
// Delegated, separate powers by context are always required:
// `context-powers.ts` holds that rule, applied here in the same way.
//
// The guard writes nothing: refused, it aborts the whole batch, so neither the operation nor its
// audit entries, revision, link or attribution reference remain. The operation's own audit entries,
// and in delegated mode its lookup entry with the outcome, record the decision.

// What the operation requests, as its batch will write it.
export type Opening = {
  // The visibility it sets; only `public` over a non-public artefact opens a route.
  visibility?: Visibility | null
  // The prepared local grant list; an external group without a grant opens a route, whatever the
  // other grants, and a kept grant opens none, even to an archived group.
  localGroups?: string | null
  // The prepared delegated grant writes of `instance`: any new reference opens a route, and one without
  // an affiliation is not described yet.
  delegatedGroups?: { instance: string; writes: string }
  // Turns inherited access on, delegated only: a route when it is off now.
  inheritsAccess?: boolean
  // A new share link, or a short link that its compare-and-set write moves to a share link it did not
  // target. The caller places the guard after that write, so the ordinary refusal comes first.
  link?: boolean
  // A restore from trash in this batch: every route the artefact still holds resumes, public
  // visibility, grants to external groups, active share links and the short links to them. A local
  // archived group opens nothing. Delegated, the ranks its context gives are a route too unless it opted
  // out, and `inactive` names the application groups that do not count, or says that none does, for a
  // listing that describes no group.
  restore?: true
  inactive?: string[] | 'all'
}

function predicates(opening: Opening, bind: (value: unknown) => string) {
  const opened: string[] = []
  if (opening.visibility === 'public') opened.push(`a.visibility <> 'public'`)
  if (opening.localGroups != null)
    opened.push(
      'EXISTS (SELECT 1 '.concat(
        resolveGroupGrantsSql(bind(opening.localGroups)),
        ` WHERE g.affiliation = 'external' AND NOT EXISTS (SELECT 1 FROM artefact_grants held
          WHERE held.artefact_id = a.id AND held.group_id = g.id))`,
      ),
    )
  if (opening.link) opened.push('1')
  if (opening.restore)
    opened.push(`a.deleted_at IS NULL AND (a.visibility = 'public'
      OR EXISTS (SELECT 1 FROM artefact_grants held JOIN groups g ON g.id = held.group_id
        WHERE held.artefact_id = a.id AND g.affiliation = 'external' AND g.status = 'active')
      OR EXISTS (SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL))`)
  return opened
}

// The rows that refuse the operation on `artefactId`, one at most, each with its `reason`, or null when
// nothing it requests can need a power; without an artefact, such as a short link to another URL, nothing
// is shared. An artefact the operation creates has no row yet, so it holds no route.
function refusal(
  { externalSharing: policy }: Pick<Config, 'externalSharing'>,
  actor: Actor,
  artefactId: string | null,
  opening: Opening,
) {
  if (artefactId === null) return null
  const values: unknown[] = [artefactId]
  const bind = (value: unknown) => `?${values.push(value)}`
  if (isDelegated(actor)) {
    const reason = openingRefusalSql(actor, opening, bind)
    if (reason === null) return null
    const rows = `FROM (SELECT live.id, ${reason} AS reason
      FROM (SELECT ?1 AS id) live LEFT JOIN artefacts a ON a.id = live.id) x WHERE x.reason IS NOT NULL`
    return { rows, values }
  }
  if (!policy.restricted) return null
  const opened = predicates(opening, bind)
  if (!opened.length) return null
  const capable = externalSharingSql(bind(actor.id), bind(policy.group ?? null))
  const from = "FROM (SELECT ?1 AS id, 'external_sharing' AS reason) x LEFT JOIN artefacts a ON a.id = x.id"
  const rows = from.concat(
    ' WHERE NOT ',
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
  if (!refused) return
  const reason = await db
    .prepare('SELECT x.reason '.concat(refused.rows))
    .bind(...refused.values)
    .first<OpeningReason>('reason')
  if (reason !== null)
    throw reason === 'external_sharing' ? new ExternalSharingError() : new ContextRefusal(reason)
}
// Those of these live artefacts on which the actor may open this route now, for an interface to offer. It
// authorizes nothing: each write decides again.
export async function openableArtefacts(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  ids: string[],
  opening: Opening,
): Promise<string[]> {
  const refusals = ids.flatMap((id) => refusal(config, actor, id, opening) ?? [])
  if (!refusals.length) return ids
  const answers = await db.batch<{ id: string }>(
    refusals.map(({ rows, values }) => db.prepare('SELECT x.id '.concat(rows)).bind(...values)),
  )
  const refused = new Set(answers.flatMap(({ results }) => results.map(({ id }) => id)))
  return ids.filter((id) => !refused.has(id))
}
type OpeningReason = 'external_sharing' | 'ceiling_route' | 'unbound_context' | 'power_missing'

// The error of an operation whose batch the guard refused. Delegated, the decision is read
// again for its reason; when it no longer refuses, the document changed meanwhile.
export async function openingRefusal(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  artefactId: string | null,
  opening: Opening,
): Promise<ArtefactError> {
  if (!isDelegated(actor)) return new ExternalSharingError()
  try {
    await requireExternalOpening(db, config, actor, artefactId, opening)
  } catch (error) {
    if (error instanceof ContextRefusal) return error
    throw error
  }
  return new ArtefactError('conflict', 'Artefact changed')
}

// What a restore from trash opens, to guard its batch. Delegated, only the external groups
// that are active now count, hidden ones included, so the operation describes them, once every other
// route is known to be allowed.
export async function restoredRoutes(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  describer: Pick<GroupQuery, 'describe'> | null,
  artefactId: string,
): Promise<Opening> {
  if (!isDelegated(actor)) return { restore: true }
  const { results } = await db
    .prepare(`SELECT delegated_group AS reference FROM artefact_grants WHERE artefact_id = ?1
      AND group_id IS NULL AND delegated_instance = ?2 AND delegated_affiliation = 'external'
      ORDER BY delegated_group`)
    .bind(artefactId, actor.delegated.instance)
    .all<{ reference: string }>()
  const external = results.map(({ reference }) => reference)
  // Not described yet, so none of them counts in this first check.
  await requireExternalOpening(db, config, actor, artefactId, { restore: true, inactive: external })
  const described = await describeByReference(describer, external)
  return { restore: true, inactive: external.filter((reference) => !described.get(reference)?.active) }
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
// nothing: the guard decides again at the write. Null with the restriction off, and in
// delegated mode, whose powers belong to each document's context.
export async function externalSharingCapability(
  db: D1Database,
  { externalSharing: policy }: Pick<Config, 'externalSharing'>,
  actor: Actor,
): Promise<boolean | null> {
  if (isDelegated(actor) || !policy.restricted) return null
  const capable = await db
    .prepare('SELECT 1 WHERE '.concat(externalSharingSql('?1', '?2')))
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
): Promise<DesignatedGroup | null> {
  if (groupId === undefined) return null
  return db
    .prepare(
      'SELECT g.slug, g.name, g.affiliation, g.status, (SELECT count(*) FROM members m WHERE '.concat(
        externalSharingSql('m.id', '?1'),
        ') AS holders FROM groups g WHERE g.id = ?1',
      ),
    )
    .bind(groupId)
    .first<DesignatedGroup>()
}
