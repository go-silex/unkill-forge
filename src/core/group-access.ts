import { activeInternalSql } from './artefact-access'

// Arguments are fixed SQL aliases and expressions, never request data.
export function groupAdminSql(actor: string): string {
  return `EXISTS (SELECT 1 FROM members group_admin WHERE group_admin.id = ${actor}
    AND group_admin.status = 'active' AND group_admin.affiliation = 'internal' AND group_admin.role = 'admin')`
}

export function managerAffiliationSql(group: string, member: string): string {
  return `(${group}.affiliation = 'external' OR ${member}.affiliation = 'internal')`
}

export function groupManagerSql(group: string, actor: string): string {
  return `(${group}.provider IS NULL AND EXISTS (SELECT 1 FROM group_managers assignment
    JOIN members group_manager ON group_manager.id = assignment.member_id
    WHERE assignment.group_id = ${group}.id AND group_manager.id = ${actor} AND group_manager.status = 'active'
      AND ${managerAffiliationSql(group, 'group_manager')}))`
}

export function visibleGroupSql(group: string, actor: string): string {
  return `(${activeInternalSql(actor)} OR ${groupManagerSql(group, actor)})`
}

export function manageGroupSql(group: string, actor: string): string {
  return `(${groupAdminSql(actor)} OR ${groupManagerSql(group, actor)})`
}
