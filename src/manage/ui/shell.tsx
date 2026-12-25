import type { Child } from 'hono/jsx'
import { BrandBlock } from '../../brand-block'
import type { Config } from '../../config'
import type { Member } from '../../core'
import { DocumentHead } from '../../head'
import { messages } from '../../i18n'
import { accessResetLabels } from './access-reset-labels'
import { AccountMenu } from './account-menu'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { NavIcon } from './nav-icons'
import { TraySearch } from './search'

export type PageHead = { lead?: string; actions?: Child }

const navGroups = [
  [
    'content',
    [
      ['/artefacts', 'artefacts', 'member'],
      ['/groups', 'groups', 'group-access'],
      ['/links', 'short', 'internal'],
    ],
  ],
  [
    'admin',
    [
      ['/admin/members', 'members', 'admin'],
      ['/admin/bots', 'bots', 'admin'],
      ['/admin/owners', 'owners', 'admin'],
      ['/admin/deleted', 'deleted', 'admin'],
      ['/admin/redirects', 'redirects', 'admin'],
      ['/admin/access-reset', 'reset', 'admin'],
    ],
  ],
] as const

// Local administration that the application owns instead in delegated mode.
const localOnly = new Set<string>(['members', 'bots', 'owners'])

export function ManageShell({
  config,
  title,
  member,
  unconfirmed,
  path,
  pendingMembers,
  hasManagedGroups,
  beforeTitle,
  lead,
  actions,
  children,
}: {
  config: Config
  title: string
  member: Member
  // Delegated, the page confirmed no rights: the shell names none.
  unconfirmed: boolean
  path: string
  pendingMembers: boolean
  hasManagedGroups: boolean
  beforeTitle?: Child
  children: Child
} & PageHead) {
  const t = messages(config)
  const topbar = config.manageNavigation === 'topbar' && !path.startsWith('/view/')
  const navigation = member.status === 'active' && (
    <>
      {path !== '/artefacts' && <TraySearch label={t.tray.search} placeholder={t.tray.searchPlaceholder} />}
      <nav class="forge-nav" aria-label={t.navigation}>
        {navGroups.map(([group, links]) => {
          const visible = links.filter(
            ([, label, minimum]) =>
              (minimum === 'member' ||
                (minimum === 'internal' && member.affiliation === 'internal') ||
                (minimum === 'group-access' && (member.affiliation === 'internal' || hasManagedGroups)) ||
                (minimum === 'admin' && member.role === 'admin')) &&
              (label !== 'short' || config.shortOrigin) &&
              (label !== 'reset' || config.authority.mode === 'delegated') &&
              (config.authority.mode !== 'delegated' ||
                !localOnly.has(label) ||
                // A contextual version can ask the application about the owners of one page.
                (label === 'owners' && config.contractVersion !== '1')) &&
              // A contextual group search needs the context of a document or a creation.
              (config.contractVersion === '1' || label !== 'groups'),
          )
          return (
            visible.length > 0 && (
              <section class="forge-nav__group" aria-label={t.tray.groups[group]}>
                <span class="forge-nav__group-label">{t.tray.groups[group]}</span>
                {visible.map(([href, label]) => (
                  <a
                    class="forge-nav__link"
                    href={href}
                    aria-current={path === href || path.startsWith(`${href}/`) ? 'page' : undefined}
                  >
                    <NavIcon
                      name={label === 'owners' || label === 'groups' ? 'members' : label}
                      class="forge-nav__icon"
                    />
                    {label === 'short'
                      ? t.short.manage.title
                      : label === 'groups'
                        ? t.groups.title
                        : label === 'owners' && config.contractVersion !== '1'
                          ? delegatedOwnerLabels(config).recovery.title
                          : label === 'reset'
                            ? accessResetLabels(config).title
                            : t[label]}
                    {label === 'members' && pendingMembers && (
                      <span class="forge-nav__pending" role="img" aria-label={t.tray.pendingMembers} />
                    )}
                  </a>
                ))}
              </section>
            )
          )
        })}
      </nav>
    </>
  )
  const titleElement = <h1 class="forge-title">{title}</h1>
  const heading =
    lead || actions ? (
      <header class="forge-page-head">
        <div>
          {titleElement}
          {lead && <p class="forge-lead">{lead}</p>}
        </div>
        {actions && <div class="forge-page-actions">{actions}</div>}
      </header>
    ) : (
      titleElement
    )
  return (
    <html lang={config.locale} data-forge-scheme={config.scheme}>
      <DocumentHead config={config} title={`${title} · ${config.name}`} />
      <body>
        <div class={topbar ? 'forge-shell forge-shell--topbar' : 'forge-shell'}>
          <header class="forge-tray">
            <div class="forge-bar">
              <BrandBlock config={config} variant="home-link" icon />
              <details class="forge-drawer">
                <summary class="forge-menu forge-button">{t.menu}</summary>
                <div class="forge-drawer__panel">
                  {navigation}
                  <AccountMenu
                    config={config}
                    member={member}
                    unconfirmed={unconfirmed}
                    path={path}
                    place="drawer"
                  />
                </div>
              </details>
            </div>
            {!topbar && (
              <div class="forge-tray__sections">
                {navigation}
                <AccountMenu
                  config={config}
                  member={member}
                  unconfirmed={unconfirmed}
                  path={path}
                  place="tray"
                />
              </div>
            )}
          </header>
          <main class="forge-content">
            {beforeTitle}
            {heading}
            {children}
          </main>
        </div>
      </body>
    </html>
  )
}
