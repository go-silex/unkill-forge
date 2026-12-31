import type { Runtime } from '../config'
import { requireMember } from './artefact-access'
import { liveAdminSql } from './artefact-head'
import {
  type ArtefactOwner,
  artefactOwner,
  artefactOwnerColumns,
  type OwnerColumns,
} from './artefact-queries'
import type { Member } from './index'
import { localAdministration } from './local-authority'
import { trimLookahead } from './pagination'

// The live documents an administrator reviews, whoever can read them. Standalone only.
export type OwnedArtefact = {
  id: string
  slug: string
  title: string
  updatedAt: number
  owner: ArtefactOwner
}

const ownedArtefactsSql = (condition: string) =>
  'SELECT a.id, a.slug, a.title, a.updated_at AS updatedAt, '.concat(
    artefactOwnerColumns,
    ' FROM artefacts a JOIN members owner ON owner.id = a.owner_id WHERE a.deleted_at IS NULL AND ',
    condition,
    ' AND a.slug > ?1 AND ',
    liveAdminSql('?2'),
    ' ORDER BY a.slug LIMIT 51',
  )
const inactiveOwnersSql = ownedArtefactsSql("(owner.status <> 'active' OR owner.affiliation <> 'internal')")
const restrictedSql = ownedArtefactsSql("a.internal_access = 'none'")

async function ownedArtefacts(runtime: Runtime, member: Member, statement: string, cursor: string) {
  const db = localAdministration(runtime)
  requireMember(member, 'admin')
  const { results } = await db
    .prepare(statement)
    .bind(cursor, member.id)
    .all<Omit<OwnedArtefact, 'owner'> & OwnerColumns>()
  const last = trimLookahead(results, 50)
  return {
    artefacts: results.map(
      ({ ownerId, ownerName, ownerActive, ...row }): OwnedArtefact => ({
        ...row,
        owner: artefactOwner({ ownerId, ownerName, ownerActive }),
      }),
    ),
    nextCursor: last?.slug,
  }
}

export const listInactiveOwners = (runtime: Runtime, member: Member, cursor = '') =>
  ownedArtefacts(runtime, member, inactiveOwnersSql, cursor)

// The live documents without an internal level, whatever their groups, links or visibility.
export const listRestrictedArtefacts = (runtime: Runtime, member: Member, cursor = '') =>
  ownedArtefacts(runtime, member, restrictedSql, cursor)
