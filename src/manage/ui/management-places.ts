import type { Config } from '../../config'
import type { Member } from '../../core'
import { folderFamily } from '../../core/folders'
import { messages } from '../../i18n'
import { accessResetLabels } from './access-reset-labels'
import { administrationLabels } from './administration-labels'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { folderSettingsLabels } from './folder-settings-labels'

export type ManagementPlace = { href: string; label: string; about: string }

export const administrationPath = '/admin'
export const restrictedPath = '/admin/restricted'

// `page` for the entry's own address, `true` for a page below it.
export const currentPlace = (href: string, path: string) =>
  path === href ? 'page' : path.startsWith(`${href}/`) ? 'true' : undefined

// Every management page the person can open. The Administration page lists them for an administrator;
// anyone else finds theirs in the account menu.
export function managementPlaces(
  config: Config,
  { role, affiliation }: Pick<Member, 'role' | 'affiliation'>,
  hasManagedGroups: boolean,
): ManagementPlace[] {
  const t = messages(config)
  const { about, restricted } = administrationLabels(config)
  const delegated = config.authority.mode === 'delegated'
  const admin = role === 'admin'
  const internal = affiliation === 'internal'
  return [
    // Delegated, the application administers people and robots.
    admin && !delegated && { href: '/admin/members', label: t.members, about: about.members },
    // Delegated, the group search needs the context of a document.
    !delegated &&
      (internal || hasManagedGroups) && { href: '/groups', label: t.groups.title, about: about.groups },
    admin && !delegated && { href: '/admin/bots', label: t.bots, about: about.bots },
    admin &&
      (delegated
        ? {
            href: '/admin/owners',
            label: delegatedOwnerLabels(config).recovery.title,
            about: about.recovery,
          }
        : { href: '/admin/owners', label: t.owners, about: about.owners }),
    admin &&
      config.requireInternalAccess && { href: restrictedPath, label: restricted, about: about.restricted },
    admin &&
      folderFamily(config.catalogueFacets) && {
        href: '/admin/folders',
        label: folderSettingsLabels(config).title,
        about: about.folders,
      },
    admin && { href: '/admin/deleted', label: t.deleted, about: about.deleted },
    admin && { href: '/admin/redirects', label: t.redirects, about: about.redirects },
    internal && config.shortOrigin && { href: '/links', label: t.short.manage.title, about: about.links },
    admin &&
      delegated && {
        href: '/admin/access-reset',
        label: accessResetLabels(config).title,
        about: about.accessReset,
      },
  ].filter((place) => !!place)
}
