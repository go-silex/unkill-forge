import type { Provider } from '../config'
import { artefactSlug } from './artefact-head'
import { auditChange } from './audit'
import { groupAdminSql, manageGroupSql, managerAffiliationSql } from './group-access'
import type { Affiliation } from './index'

type GroupKey = { id: string; slug: string }
type NewGroup = { slug: string; name: string; affiliation: Affiliation; provider: string | null }
type GroupChange =
  | { action: 'rename'; name: string }
  | { action: 'delete' }
  | { action: 'add-member' | 'remove-member' | 'add-manager' | 'remove-manager'; memberId: string }

const admin = groupAdminSql('?1')
const groupKey = 'g.id = ?2 AND g.slug = ?3'
const adminGroup = [groupKey, 'AND', admin].join(' ')
const manualAdmin = adminGroup + ' AND g.provider IS NULL'
const manualManager = [groupKey, 'AND g.provider IS NULL AND', manageGroupSql('g', '?1')].join(' ')
const memberAffiliation = 'm.affiliation = g.affiliation'
const managerAffiliation = managerAffiliationSql('g', 'm')

const createSql = [
  'INSERT INTO groups (id, slug, name, affiliation, provider, created_by, created_at)',
  'SELECT ?2, ?3, ?4, ?5, ?6, ?1, ?7 WHERE',
  admin,
  'ON CONFLICT(slug) DO NOTHING RETURNING id',
].join(' ')
const renameSql = [
  'UPDATE groups AS g SET name = ?4 WHERE',
  adminGroup,
  'AND g.name <> ?4 RETURNING id',
].join(' ')
const deleteSql = ['DELETE FROM groups AS g WHERE', adminGroup, 'RETURNING id'].join(' ')

// Table and predicate fragments below are fixed by the operation, never supplied by a caller.
function addAssignmentSql(table: 'group_members' | 'group_managers', affiliation: string) {
  return [
    'INSERT INTO',
    table,
    `(group_id, member_id, added_by, added_at) SELECT g.id, m.id, ?1, ?5
      FROM groups g JOIN members m ON m.id = ?4 WHERE m.status = 'active' AND`,
    manualAdmin,
    'AND',
    affiliation,
    'ON CONFLICT(group_id, member_id) DO NOTHING RETURNING group_id',
  ].join(' ')
}

const addMemberSql = addAssignmentSql('group_members', memberAffiliation)
const addManagerSql = addAssignmentSql('group_managers', managerAffiliation)
const removeMemberSql = [
  'DELETE FROM group_members WHERE group_id = ?2 AND member_id = ?4',
  'AND EXISTS (SELECT 1 FROM groups g WHERE',
  manualManager,
  ') RETURNING group_id',
].join(' ')
const managerRemovalScope = [
  manualAdmin,
  'AND EXISTS (SELECT 1 FROM group_managers gm WHERE gm.group_id = g.id AND gm.member_id = ?4)',
].join(' ')
const removeManagerSql = [
  'DELETE FROM group_managers WHERE group_id = ?2 AND member_id = ?4',
  'AND EXISTS (SELECT 1 FROM groups g WHERE',
  manualAdmin,
  ') RETURNING group_id',
].join(' ')

function linkedInvites(droppingManager: boolean) {
  return [
    'FROM invites WHERE used_at IS NULL',
    droppingManager ? 'AND group_manager = 1 AND created_by = ?4' : '',
    `AND token_hash IN (SELECT target.invite_hash FROM groups g
      JOIN invite_groups target ON target.group_id = g.id WHERE`,
    droppingManager ? managerRemovalScope : adminGroup,
    ')',
  ].join(' ')
}

const inviteRevokeAudit = `INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2),
    substr('89ab', 1 + (random() & 3), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6)))),
    ?5, ?1, 'invite.revoke', json_object('id', token_hash) `
const deletingGroupInvites = linkedInvites(false)
const removingManagerInvites = linkedInvites(true)

function validName(name: string) {
  return name.length >= 1 && name.length <= 100 && !name.includes('\0')
}

export function supportsGroupSync(provider: Provider) {
  return provider.type === 'oidc' && !!provider.groupsClaim
}

export async function createGroup(
  db: D1Database,
  actorId: string,
  { slug, name, affiliation, provider }: NewGroup,
  providers: readonly Provider[],
  now: number,
): Promise<'created' | 'conflict' | 'invalid'> {
  name = name.trim()
  if (
    !artefactSlug.test(slug) ||
    !validName(name) ||
    (affiliation !== 'internal' && affiliation !== 'external') ||
    (provider !== null && !providers.some((entry) => entry.id === provider && supportsGroupSync(entry)))
  )
    return 'invalid'
  const id = crypto.randomUUID()
  const [result] = await db.batch([
    db.prepare(createSql).bind(actorId, id, slug, name, affiliation, provider, now),
    auditChange(db, now, actorId, 'group.create', { id, slug, name, affiliation, provider }),
  ])
  return result.results.length === 1 ? 'created' : 'conflict'
}

export async function changeGroup(
  db: D1Database,
  actorId: string,
  { id, slug }: GroupKey,
  change: GroupChange,
  now: number,
): Promise<boolean> {
  const key = [actorId, id, slug] as const
  const audit = (action: string, detail?: object) =>
    auditChange(db, now, actorId, action, { id, slug, ...detail })
  let mutation: D1PreparedStatement
  let event: D1PreparedStatement
  let revoked: [string, string | null] | undefined
  switch (change.action) {
    case 'rename': {
      const name = change.name.trim()
      if (!validName(name)) return false
      mutation = db.prepare(renameSql).bind(...key, name)
      event = audit('group.rename', { name })
      break
    }
    case 'delete':
      mutation = db.prepare(deleteSql).bind(...key)
      event = audit('group.delete')
      revoked = [deletingGroupInvites, null]
      break
    case 'add-member':
      mutation = db.prepare(addMemberSql).bind(...key, change.memberId, now)
      event = audit('group.member.add', { memberId: change.memberId })
      break
    case 'remove-member':
      mutation = db.prepare(removeMemberSql).bind(...key, change.memberId)
      event = audit('group.member.remove', { memberId: change.memberId })
      break
    case 'add-manager':
      mutation = db.prepare(addManagerSql).bind(...key, change.memberId, now)
      event = audit('group.manager.add', { memberId: change.memberId })
      break
    case 'remove-manager':
      mutation = db.prepare(removeManagerSql).bind(...key, change.memberId)
      event = audit('group.manager.remove', { memberId: change.memberId })
      revoked = [removingManagerInvites, change.memberId]
      break
  }
  // Revoke while the target links still exist; the same live authority and target guard the mutation.
  const statements: D1PreparedStatement[] = []
  if (revoked) {
    const [scope, managerId] = revoked
    statements.push(
      db.prepare(inviteRevokeAudit + scope).bind(...key, managerId, now),
      db.prepare('DELETE ' + scope).bind(...key, ...(managerId === null ? [] : [managerId])),
    )
  }
  const mutationIndex = statements.length
  statements.push(mutation, event)
  return (await db.batch(statements))[mutationIndex].results.length === 1
}
