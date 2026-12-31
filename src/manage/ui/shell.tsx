import type { Child } from 'hono/jsx'
import { BrandBlock } from '../../brand-block'
import type { Config } from '../../config'
import type { Member } from '../../core'
import type { Folder } from '../../core/folders'
import { DocumentHead } from '../../head'
import { messages } from '../../i18n'
import { PageTitle } from '../../page-title'
import { currentPlace, managementPlaces } from './management-places'
import { QuickSearch } from './search'
import { AdminSections, type CatalogueScope, Sidebar } from './sidebar'

// `folders`: read by the catalogue's own operation. The shell never reads documents itself.
export type PageHead = {
  lead?: string
  actions?: Child
  scope?: CatalogueScope
  folders?: readonly Folder[]
}

export function ManageShell({
  config,
  title,
  member,
  unconfirmed,
  path,
  pendingMembers,
  hasManagedGroups,
  publisher,
  beforeTitle,
  lead,
  actions,
  scope,
  folders,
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
  publisher: boolean
  beforeTitle?: Child
  children: Child
} & PageHead) {
  const t = messages(config)
  const places = managementPlaces(config, member, hasManagedGroups, pendingMembers)
  const active = member.status === 'active'
  const administering =
    active && member.role === 'admin' && places.some(({ href }) => currentPlace(href, path))
  const sidebar = (place: 'tray' | 'drawer') => (
    <Sidebar
      config={config}
      member={member}
      unconfirmed={unconfirmed}
      path={path}
      scope={scope}
      folders={folders}
      publisher={publisher}
      places={places}
      place={place}
    />
  )
  const titleElement = <PageTitle>{title}</PageTitle>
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
        <div class="forge-shell">
          <header class="forge-tray">
            <div class="forge-bar">
              <BrandBlock config={config} variant="home-link" icon />
              <details class="forge-drawer">
                <summary class="forge-menu forge-button">{t.menu}</summary>
                <div class="forge-drawer__panel">{sidebar('drawer')}</div>
              </details>
            </div>
            <div class="forge-tray__sections">{sidebar('tray')}</div>
          </header>
          <main class="forge-content">
            {active && path !== '/artefacts' && <QuickSearch label={t.tray.search} />}
            {administering && <AdminSections config={config} path={path} places={places} />}
            {beforeTitle}
            {heading}
            {children}
          </main>
        </div>
      </body>
    </html>
  )
}
