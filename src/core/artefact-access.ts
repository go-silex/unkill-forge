import { ArtefactError } from './artefact-error'
import type { Member } from './index'

export const internalAccessValues = ['none', 'reader', 'editor', 'manager'] as const
export type InternalAccess = (typeof internalAccessValues)[number]
export type ArtefactAccess = Exclude<InternalAccess, 'none'>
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

// Inputs are fixed query aliases and SQL expressions, not request data. Callers select only live artefacts.
export function accessRankSql(artefact: string, memberId: string): string {
  return `COALESCE((SELECT max(
      CASE WHEN ${artefact}.visibility = 'public' THEN 1 ELSE 0 END,
      CASE WHEN access_member.affiliation <> 'internal' THEN 0
        WHEN access_member.role = 'admin' OR ${artefact}.owner_id = access_member.id THEN 3
        ELSE CASE ${artefact}.internal_access WHEN 'manager' THEN 3 WHEN 'editor' THEN 2 WHEN 'reader' THEN 1 ELSE 0 END
      END
    ) FROM members access_member WHERE access_member.id = ${memberId} AND access_member.status = 'active'), 0)`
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
