import { type Actor, isDelegated } from './actor-projection'
import { ArtefactError, HiddenArtefactError } from './artefact-error'

export const artefactAccessValues = ['reader', 'editor', 'manager'] as const
export const internalAccessValues = ['none', ...artefactAccessValues] as const
export type InternalAccess = (typeof internalAccessValues)[number]
export type ArtefactAccess = (typeof artefactAccessValues)[number]
export type MemberRequirement = 'member' | 'internal' | 'admin'

const ranks = { reader: 1, editor: 2, manager: 3 } as const satisfies Record<ArtefactAccess, number>
const levels = [null, 'reader', 'editor', 'manager'] as const

export function accessLevel(rank: number): ArtefactAccess | null {
  return levels[rank] ?? null
}

// A delegated actor is active by confirmation; its affiliation and administration are its facts.
export function requireMember(actor: Actor, minimum: MemberRequirement = 'member') {
  const { status, affiliation, admin } = isDelegated(actor)
    ? { status: 'active', ...actor.delegated }
    : { ...actor, admin: actor.role === 'admin' }
  if (status !== 'active') throw new ArtefactError('forbidden', 'An active member is required')
  if (minimum !== 'member' && affiliation !== 'internal') {
    throw new ArtefactError('forbidden', 'An active internal member is required')
  }
  if (minimum === 'admin' && !admin) {
    throw new ArtefactError('forbidden', 'An active admin is required')
  }
}

// Whether the facts reach the artefact's stored context only
// when `list` names that very context in the facts' instance. An artefact without a context, or facts
// without that list, are never reached. The list is an uncorrelated subquery, built once per statement like the groups below.
type ContextList = 'owns' | `inherits.${ArtefactAccess}`
function inContextSql(artefact: string, facts: string, list: ContextList): string {
  return `(${artefact}.context_instance IS json_extract(${facts}, '$.instance')
    AND ${artefact}.context_ref IN (SELECT value FROM json_each(${facts}, '$.${list}')))`
}

// The internal access level that applies to the actor: standalone, the one the artefact stores; delegated,
// their own rank in the artefact's context, unless the artefact opted out of it. No other source is read here.
function receivedLevelSql(artefact: string, facts?: string): string {
  if (facts === undefined) return `${artefact}.internal_access`
  const inherited = artefactAccessValues
    .map((rank) => `WHEN ${inContextSql(artefact, facts, `inherits.${rank}`)} THEN '${rank}'`)
    .join(' ')
  return `CASE WHEN ${artefact}.inherits_access = 0 THEN NULL ${inherited} END`
}

// Whether the actor owns the artefact. Delegated, only a delegated reference row owns for the actor,
// never a local row with an equal ID, and only while the actor is attached to
// the artefact's context. `owner_id` never changes when that attachment ends or returns.
export function ownsSql(artefact: string, memberId: string, facts?: string): string {
  const owned = `${artefact}.owner_id = ${memberId}`
  return facts === undefined
    ? owned
    : `${owned} AND EXISTS (SELECT 1 FROM members owner_reference
        WHERE owner_reference.id = ${memberId} AND owner_reference.kind = 'delegated')
        AND ${inContextSql(artefact, facts, 'owns')}`
}

// The rank of an access level column or parameter.
function rankSql(access: string) {
  return `CASE ${access} WHEN 'manager' THEN 3 WHEN 'editor' THEN 2 WHEN 'reader' THEN 1 ELSE 0 END`
}

// The one document rank. Inputs are fixed query aliases and SQL expressions, not request data; callers
// select only live artefacts. Without `facts` the actor is the active local member and its grants are
// local groups it belongs to, read from D1 in this statement. With `facts`, the expression of a
// delegated actor's facts (`actorFacts`), the same policy reads only those facts: `memberId` is the
// attribution reference, and a grant applies when it names one of the actor's groups in the facts'
// instance with the actor's affiliation, whatever the artefact's context. The membership list is an
// uncorrelated subquery, built once per statement and probed for each grant, never scanned per
// candidate. Delegated facts limit ownership and internal access to the artefact's context.
export function accessRankSql(artefact: string, memberId: string, facts?: string): string {
  return policySql(
    artefact,
    facts === undefined
      ? {
          admin: "access_member.role = 'admin'",
          grants: `FROM artefact_grants ag
        CROSS JOIN group_members gm ON gm.group_id = ag.group_id AND gm.member_id = access_member.id
        JOIN groups g ON g.id = ag.group_id AND g.affiliation = access_member.affiliation AND g.status = 'active'
        WHERE ag.artefact_id = ${artefact}.id`,
          actor: `FROM members access_member WHERE access_member.id = ${memberId} AND access_member.status = 'active'`,
        }
      : {
          admin: 'access_member.admin',
          grants: `FROM artefact_grants ag WHERE ag.artefact_id = ${artefact}.id AND ag.group_id IS NULL
        AND ag.delegated_instance = access_member.instance AND ag.delegated_affiliation = access_member.affiliation
        AND ag.delegated_group IN (SELECT value FROM json_each(${facts}, '$.groups'))`,
          actor: `FROM (SELECT ${memberId} AS id, json_extract(${facts}, '$.instance') AS instance,
        json_extract(${facts}, '$.affiliation') AS affiliation, json_extract(${facts}, '$.admin') AS admin) access_member`,
        },
    facts,
  )
}

// The rank of an external person whose only group is this one, by the same policy: no such member exists or
// is read. `group` is the ID of a local group or, delegated, the facts of that person (`clientFacts`).
export function clientRankSql(artefact: string, group: string, delegated: boolean): string {
  if (delegated) return accessRankSql(artefact, 'NULL', group)
  return policySql(artefact, {
    admin: '0',
    grants: `FROM artefact_grants ag
        JOIN groups g ON g.id = ag.group_id AND g.affiliation = access_member.affiliation AND g.status = 'active'
        WHERE ag.artefact_id = ${artefact}.id AND ag.group_id = ${group}`,
    actor: "FROM (SELECT NULL AS id, 'external' AS affiliation) access_member",
  })
}

// `grants` and `actor` are the FROM clauses of the person's grants and of the person.
type RankSource = { admin: string; grants: string; actor: string }
function policySql(artefact: string, source: RankSource, facts?: string): string {
  const received = receivedLevelSql(artefact, facts)
  return `COALESCE((SELECT CASE
    WHEN access_member.affiliation = 'internal'
      AND (${source.admin} OR (${ownsSql(artefact, 'access_member.id', facts)})
        OR ${received} = 'manager') THEN 3
    ELSE max(
      CASE WHEN ${artefact}.visibility = 'public' THEN 1 ELSE 0 END,
      CASE WHEN access_member.affiliation = 'internal' THEN ${rankSql(received)} ELSE 0 END,
      COALESCE((SELECT MAX(CASE WHEN access_member.affiliation = 'external' THEN 1 ELSE ${rankSql('ag.access')} END)
        ${source.grants}), 0)
    ) END ${source.actor}), 0)`
}

export function activeInternalSql(memberId: string, facts?: string): string {
  if (facts !== undefined) return `json_extract(${facts}, '$.affiliation') = 'internal'`
  return `EXISTS (SELECT 1 FROM members internal_member WHERE internal_member.id = ${memberId}
      AND internal_member.status = 'active' AND internal_member.affiliation = 'internal')`
}

export function requireArtefactAccess(rank: number, minimum: ArtefactAccess, hiddenConflict = false) {
  if (rank === 0) {
    if (hiddenConflict) throw new HiddenArtefactError()
    throw new ArtefactError('not_found', 'Artefact not found')
  }
  if (rank < ranks[minimum]) throw new ArtefactError('forbidden', `${minimum} access is required`)
}
