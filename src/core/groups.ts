import { base64url } from 'jose'
import { z } from 'zod'
import { activeInternalSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { decodeCursor, artefactSlug as groupSlug } from './artefact-head'
import { groupAdminSql, groupManagerSql, manageGroupSql, visibleGroupSql } from './group-access'
import type { Affiliation } from './index'
import { adminPageSize, trimLookahead } from './pagination'

export { changeGroup, createGroup } from './groups-changes'
export { type GroupDetails, getGroupDetails, getManageableGroup } from './groups-details'
export { groupSlug }

type GroupRow = { slug: string; name: string; affiliation: Affiliation; synced: number }
type ManagedRow = GroupRow & { id: string; memberCount: number; manageable: number }
export type InviteGroupChoice = Pick<ManagedRow, 'id' | 'name' | 'affiliation'>

const slugCursor = z.string().regex(groupSlug)
const listCursor = z.tuple([slugCursor, z.string().max(100)])
const managedCursor = z.tuple([slugCursor])
const internal = activeInternalSql('?1')
const admin = groupAdminSql('?1')
const manager = groupManagerSql('g', '?1')
const canManage = manageGroupSql('g', '?1')

const checkInternal = 'SELECT 1 WHERE ' + internal
const checkAdmin = 'SELECT 1 WHERE ' + admin
const listInternal = [
  'SELECT g.slug, g.name, g.affiliation, g.provider IS NOT NULL AS synced FROM groups g WHERE',
  internal,
  `AND g.slug > ?2 AND (?3 = '' OR instr(g.slug, lower(?3)) > 0 OR instr(lower(g.name), lower(?3)) > 0)
  ORDER BY g.slug LIMIT ?4`,
].join(' ')
const listVisible = [
  'SELECT g.id, g.slug, g.name, g.affiliation, g.provider IS NOT NULL AS synced,',
  canManage,
  `AS manageable, (SELECT count(*) FROM group_members gm JOIN members m ON m.id = gm.member_id
    WHERE gm.group_id = g.id AND m.status = 'active' AND m.affiliation = g.affiliation) AS memberCount
  FROM groups g WHERE g.slug > ?2 AND`,
  visibleGroupSql('g', '?1'),
  'ORDER BY g.slug LIMIT ?3',
].join(' ')
const probeManager = [
  'SELECT 1 FROM group_managers gm JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = ?1 AND',
  manager,
  'LIMIT 1',
].join(' ')
const inviteChoices = [
  "SELECT id, name, affiliation FROM groups WHERE provider IS NULL AND status = 'active' AND",
  admin,
  'ORDER BY slug',
].join(' ')

export async function listGroups(
  db: D1Database,
  actorId: string,
  { query = '', cursor }: { query?: string; cursor?: string } = {},
) {
  const literal = query.trim()
  if (literal.length > 100) throw new ArtefactError('invalid_input', 'Group query is too long')
  const after = cursor === undefined ? null : decodeCursor(cursor, listCursor)
  if (after && after[1] !== literal)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different query')
  const [authority, { results }] = await db.batch<GroupRow>([
    db.prepare(checkInternal).bind(actorId),
    db.prepare(listInternal).bind(actorId, after?.[0] ?? '', literal, adminPageSize + 1),
  ])
  if (!authority.results.length) throw new ArtefactError('forbidden', 'An active internal member is required')
  const last = trimLookahead(results, adminPageSize)
  return {
    groups: results.map(({ synced, ...row }) => ({ ...row, synced: !!synced })),
    nextCursor: last ? base64url.encode(JSON.stringify([last.slug, literal])) : undefined,
  }
}

export async function listManagedGroups(db: D1Database, actorId: string, cursor?: string) {
  const after = cursor === undefined ? null : decodeCursor(cursor, managedCursor)[0]
  const [authority, { results }] = await db.batch<ManagedRow>([
    db.prepare(checkAdmin).bind(actorId),
    db.prepare(listVisible).bind(actorId, after ?? '', adminPageSize + 1),
  ])
  const last = trimLookahead(results, adminPageSize)
  return {
    groups: results.map(({ synced, manageable, ...row }) => ({
      ...row,
      synced: !!synced,
      manageable: !!manageable,
    })),
    nextCursor: last ? base64url.encode(JSON.stringify([last.slug])) : undefined,
    canCreate: authority.results.length > 0,
  }
}

export async function hasManagedGroups(db: D1Database, actorId: string): Promise<boolean> {
  return (await db.prepare(probeManager).bind(actorId).first()) !== null
}

export async function listInviteGroupChoices(db: D1Database, actorId: string): Promise<InviteGroupChoice[]> {
  const { results } = await db.prepare(inviteChoices).bind(actorId).all<InviteGroupChoice>()
  return results
}
