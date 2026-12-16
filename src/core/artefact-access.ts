import { ArtefactError } from './artefact-error'
import type { Member } from './index'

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

export function requireMember(member: Member, minimum: MemberRequirement = 'member') {
  if (member.status !== 'active') throw new ArtefactError('forbidden', 'An active member is required')
  if (minimum !== 'member' && member.affiliation !== 'internal') {
    throw new ArtefactError('forbidden', 'An active internal member is required')
  }
  if (minimum === 'admin' && member.role !== 'admin') {
    throw new ArtefactError('forbidden', 'An active admin is required')
  }
}

function rankSql(access: string) {
  return `CASE ${access} WHEN 'manager' THEN 3 WHEN 'editor' THEN 2 WHEN 'reader' THEN 1 ELSE 0 END`
}

// Inputs are fixed query aliases and SQL expressions, not request data. Callers select only live artefacts.
export function accessRankSql(artefact: string, memberId: string): string {
  return `COALESCE((SELECT CASE
    WHEN access_member.affiliation = 'internal'
      AND (access_member.role = 'admin' OR ${artefact}.owner_id = access_member.id
        OR ${artefact}.internal_access = 'manager') THEN 3
    ELSE max(
      CASE WHEN ${artefact}.visibility = 'public' OR ${globalPublicationSql('access_member.id')} THEN 1 ELSE 0 END,
      CASE WHEN access_member.affiliation = 'internal' THEN ${rankSql(`${artefact}.internal_access`)} ELSE 0 END,
      COALESCE((SELECT MAX(CASE WHEN access_member.affiliation = 'external' THEN 1 ELSE ${rankSql('ag.access')} END)
        FROM artefact_grants ag
        CROSS JOIN group_members gm ON gm.group_id = ag.group_id AND gm.member_id = access_member.id
        JOIN groups g ON g.id = ag.group_id AND g.affiliation = access_member.affiliation
        WHERE ag.artefact_id = ${artefact}.id), 0)
    ) END FROM members access_member WHERE access_member.id = ${memberId} AND access_member.status = 'active'), 0)`
}

export function globalPublicationSql(memberId: string): string {
  return `EXISTS (SELECT 1 FROM members publication_member WHERE publication_member.id = ${memberId}
    AND publication_member.status = 'active' AND publication_member.affiliation = 'internal'
    AND publication_member.kind = 'bot' AND publication_member.global_publication = 1)`
}

export function publicationRankSql(artefact: string, memberId: string): string {
  return `max(${accessRankSql(artefact, memberId)}, CASE WHEN ${globalPublicationSql(memberId)} THEN 2 ELSE 0 END)`
}

export function activeInternalSql(memberId: string): string {
  return `EXISTS (SELECT 1 FROM members internal_member WHERE internal_member.id = ${memberId}
      AND internal_member.status = 'active' AND internal_member.affiliation = 'internal')`
}

export function requireArtefactAccess(rank: number, minimum: ArtefactAccess, hiddenConflict = false) {
  if (rank === 0) {
    if (hiddenConflict) throw new ArtefactError('conflict', 'The slug is unavailable')
    throw new ArtefactError('not_found', 'Artefact not found')
  }
  if (rank < ranks[minimum]) throw new ArtefactError('forbidden', `${minimum} access is required`)
}
