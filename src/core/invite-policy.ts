import { groupAdminSql, groupManagerSql } from './group-access'

// Alias expressions are fixed by the caller, never supplied by a request.
export function allInviteGroupsManagedSql(invite: string, actor: string) {
  return `NOT EXISTS (SELECT 1 FROM invite_groups managed_target JOIN groups managed_group ON managed_group.id = managed_target.group_id
    WHERE managed_target.invite_hash = ${invite}.token_hash AND NOT (${groupManagerSql('managed_group', actor)}))`
}

export function inviteHasGroupsSql(invite: string) {
  return `EXISTS (SELECT 1 FROM invite_groups invite_target WHERE invite_target.invite_hash = ${invite}.token_hash)`
}

export function activeInviteSql(invite: string) {
  return `${invite}.used_at IS NULL AND ${invite}.expires_at > unixepoch('subsec') * 1000 AND (
    (${invite}.group_manager = 0 AND ${groupAdminSql(`${invite}.created_by`)}) OR
    (${invite}.group_manager = 1 AND ${inviteHasGroupsSql(invite)}
      AND ${allInviteGroupsManagedSql(invite, `${invite}.created_by`)}))`
}
