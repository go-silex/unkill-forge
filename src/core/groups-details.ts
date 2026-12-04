import { artefactSlug } from './artefact-head'
import { groupAdminSql, manageGroupSql, managerAffiliationSql } from './group-access'
import type { Affiliation } from './index'
import { adminPageSize, trimLookahead } from './pagination'

type GroupMetadata = {
  id: string
  slug: string
  name: string
  affiliation: Affiliation
  synced: boolean
  canAdminister: boolean
}
type GroupRow = Omit<GroupMetadata, 'synced' | 'canAdminister'> & {
  synced: number
  canAdminister: number
}
type Person = { id: string; name: string; email: string | null }
type Candidate = Person & { canJoin: boolean; canManage: boolean }
type CandidateRow = Person & { canJoin: number; canManage: number }
type DetailPages = { memberAfter?: string; managerAfter?: string; candidateAfter?: string }

export type GroupDetails = GroupMetadata & {
  members: Person[]
  managers: Person[]
  candidates: Candidate[]
  nextMemberAfter?: string
  nextManagerAfter?: string
  nextCandidateAfter?: string
}

const admin = groupAdminSql('?1')
const detailGroup = 'g.slug = ?2 AND ' + manageGroupSql('g', '?1')
const personPage = "AND m.status = 'active' AND m.id > ?3 ORDER BY m.id LIMIT ?4"
const managerAffiliation = managerAffiliationSql('g', 'm')

const header = [
  'SELECT g.id, g.slug, g.name, g.affiliation, g.provider IS NOT NULL AS synced,',
  admin,
  'AS canAdminister FROM groups g WHERE',
  detailGroup,
].join(' ')
const membersSql = [
  `SELECT m.id, m.name, m.email FROM groups g JOIN group_members gm ON gm.group_id = g.id
    JOIN members m ON m.id = gm.member_id WHERE`,
  detailGroup,
  'AND m.affiliation = g.affiliation',
  personPage,
].join(' ')
const managersSql = [
  `SELECT m.id, m.name, m.email FROM groups g JOIN group_managers gm ON gm.group_id = g.id
    JOIN members m ON m.id = gm.member_id WHERE`,
  detailGroup,
  'AND g.provider IS NULL AND',
  managerAffiliation,
  personPage,
].join(' ')
const candidatesSql = [
  'SELECT m.id, m.name, m.email, (m.affiliation = g.affiliation AND gm.member_id IS NULL) AS canJoin, (',
  managerAffiliation,
  `AND manager.member_id IS NULL) AS canManage FROM groups g CROSS JOIN members m
    LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.member_id = m.id
    LEFT JOIN group_managers manager ON manager.group_id = g.id AND manager.member_id = m.id
    WHERE g.slug = ?2 AND g.provider IS NULL AND`,
  admin,
  'AND (canJoin OR canManage)',
  personPage,
].join(' ')

function groupMetadata({ synced, canAdminister, ...metadata }: GroupRow): GroupMetadata {
  return { ...metadata, synced: !!synced, canAdminister: !!canAdminister }
}

export async function getManageableGroup(db: D1Database, actorId: string, slug: string) {
  if (!artefactSlug.test(slug)) return null
  const group = await db.prepare(header).bind(actorId, slug).first<GroupRow>()
  return group ? groupMetadata(group) : null
}

export async function getGroupDetails(
  db: D1Database,
  actorId: string,
  slug: string,
  { memberAfter = '', managerAfter = '', candidateAfter = '' }: DetailPages = {},
): Promise<GroupDetails | null> {
  if (!artefactSlug.test(slug)) return null
  const [metadata, memberPage, managerPage, candidatePage] = await db.batch([
    db.prepare(header).bind(actorId, slug),
    db.prepare(membersSql).bind(actorId, slug, memberAfter, adminPageSize + 1),
    db.prepare(managersSql).bind(actorId, slug, managerAfter, adminPageSize + 1),
    db.prepare(candidatesSql).bind(actorId, slug, candidateAfter, adminPageSize + 1),
  ])
  const group = metadata.results[0] as GroupRow | undefined
  if (!group) return null
  const members = memberPage.results as Person[]
  const managers = managerPage.results as Person[]
  const candidates = candidatePage.results as CandidateRow[]
  return {
    ...groupMetadata(group),
    nextMemberAfter: trimLookahead(members, adminPageSize)?.id,
    nextManagerAfter: trimLookahead(managers, adminPageSize)?.id,
    nextCandidateAfter: trimLookahead(candidates, adminPageSize)?.id,
    members,
    managers,
    candidates: candidates.map(({ canJoin, canManage, ...row }) => ({
      ...row,
      canJoin: !!canJoin,
      canManage: !!canManage,
    })),
  }
}
