import type { Config } from '../../config'
import type { Member } from '../../core'
import { type Folder, folderFamily } from '../../core/folders'
import { messages } from '../../i18n'
import { AccountMenu } from './account-menu'
import { catalogueLabels } from './catalogue-labels'
import { folderHref, folderName } from './folders'
import { currentPlace, type ManagementPlace } from './management-places'
import { NavIcon, type NavIconName } from './nav-icons'

// The catalogue place a page shows: a list of one's own, or a folder by its tag (`null`: unfiled).
export type CatalogueScope = 'mine' | 'favourites' | { folder: string | null }

function PendingDot({ config }: { config: Config }) {
  return <span class="forge-nav__pending" role="img" aria-label={messages(config).tray.pendingMembers} />
}

function Entry({
  href,
  icon,
  label,
  current,
  pending,
  config,
}: {
  href: string
  icon: NavIconName
  label: string
  current: 'page' | 'true' | undefined
  pending?: boolean
  config: Config
}) {
  return (
    <a class="forge-nav__link" href={href} aria-current={current}>
      <NavIcon name={icon} class="forge-nav__icon" />
      {label}
      {pending && <PendingDot config={config} />}
    </a>
  )
}

export function Sidebar({
  config,
  member,
  unconfirmed,
  path,
  scope,
  folders = [],
  publisher,
  places,
  place,
}: {
  config: Config
  member: Member
  unconfirmed: boolean
  path: string
  scope: CatalogueScope | undefined
  folders: readonly Folder[] | undefined
  publisher: boolean
  places: ManagementPlace[]
  place: 'tray' | 'drawer'
}) {
  const t = messages(config)
  const labels = catalogueLabels(config)
  const internal = member.affiliation === 'internal'
  const admin = member.role === 'admin'
  const family = folderFamily(config.catalogueFacets)?.label[config.locale]
  const open = typeof scope === 'object' ? scope.folder : undefined
  return (
    <>
      {member.status === 'active' && (
        <nav class="forge-nav" aria-label={t.navigation}>
          {publisher && (
            <a
              class="forge-button forge-button--primary forge-nav__new"
              href="/connect#first-publish"
              aria-current={currentPlace('/connect', path)}
            >
              <NavIcon name="create" class="forge-nav__icon" />
              {t.tray.create}
            </a>
          )}
          <div class="forge-nav__documents">
            <Entry
              config={config}
              href="/artefacts"
              icon="artefacts"
              label={t.tray.all}
              current={scope ? undefined : currentPlace('/artefacts', path)}
            />
            {/* Only internal people own documents; an address kept from then still marks its entry. */}
            {(internal || scope === 'mine') && (
              <Entry
                config={config}
                href="/artefacts?mine=1"
                icon="person"
                label={labels.mine}
                current={scope === 'mine' ? 'page' : undefined}
              />
            )}
            <Entry
              config={config}
              href="/artefacts?favourites=1"
              icon="favourites"
              label={labels.favourites}
              current={scope === 'favourites' ? 'page' : undefined}
            />
            {folders.length > 0 && (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, not links.
              <div class="forge-nav__folders" role="group" aria-label={family}>
                <p class="forge-nav__label" aria-hidden="true">
                  {family}
                </p>
                {folders.map((folder) => (
                  <Entry
                    config={config}
                    href={folderHref(folder)}
                    icon="folder"
                    label={folderName(config, folder)}
                    current={folder.tag === open ? 'page' : undefined}
                  />
                ))}
              </div>
            )}
          </div>
          {admin && (
            <div class="forge-nav__admin">
              <Entry
                config={config}
                href={places[0].href}
                icon="admin"
                label={t.tray.admin}
                current={
                  currentPlace(places[0].href, path) ??
                  (places.some(({ href }) => currentPlace(href, path)) ? 'true' : undefined)
                }
                pending={places.some(({ pending }) => pending)}
              />
            </div>
          )}
        </nav>
      )}
      <AccountMenu
        config={config}
        member={member}
        unconfirmed={unconfirmed}
        path={path}
        places={admin ? [] : places}
        place={place}
      />
    </>
  )
}

export function AdminSections({
  config,
  path,
  places,
}: {
  config: Config
  path: string
  places: ManagementPlace[]
}) {
  return (
    <nav class="forge-sections" aria-label={messages(config).tray.admin}>
      {places.map(({ href, label, pending }) => (
        <a class="forge-sections__link" href={href} aria-current={currentPlace(href, path)}>
          {label}
          {pending && <PendingDot config={config} />}
        </a>
      ))}
    </nav>
  )
}
