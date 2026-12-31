import type { Config } from '../../config'
import type { Member } from '../../core'
import { folderFamily } from '../../core/folders'
import { messages } from '../../i18n'
import { accessResetLabels } from './access-reset-labels'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { folderSettingsLabels } from './folder-settings-labels'

export type ManagementPlace = { href: string; label: string; pending?: boolean }

// `page` for the entry's own address, `true` for a page below it.
export const currentPlace = (href: string, path: string) =>
  path === href ? 'page' : path.startsWith(`${href}/`) ? 'true' : undefined

// Every management page the person can open. An administrator reaches them through Administration;
// anyone else finds theirs in the account menu.
export function managementPlaces(
  config: Config,
  member: Member,
  hasManagedGroups: boolean,
  pendingMembers: boolean,
): ManagementPlace[] {
  const t = messages(config)
  const delegated = config.authority.mode === 'delegated'
  const admin = member.role === 'admin'
  const internal = member.affiliation === 'internal'
  return [
    // Delegated, the application administers people and robots.
    admin && !delegated && { href: '/admin/members', label: t.members, pending: pendingMembers },
    // Delegated, the group search needs the context of a document.
    !delegated && (internal || hasManagedGroups) && { href: '/groups', label: t.groups.title },
    admin && !delegated && { href: '/admin/bots', label: t.bots },
    admin && {
      href: '/admin/owners',
      label: delegated ? delegatedOwnerLabels(config).recovery.title : t.owners,
    },
    admin &&
      folderFamily(config.catalogueFacets) && {
        href: '/admin/folders',
        label: folderSettingsLabels(config).title,
      },
    admin && { href: '/admin/deleted', label: t.deleted },
    admin && { href: '/admin/redirects', label: t.redirects },
    internal && config.shortOrigin && { href: '/links', label: t.short.manage.title },
    admin && delegated && { href: '/admin/access-reset', label: accessResetLabels(config).title },
  ].filter((place) => !!place)
}
