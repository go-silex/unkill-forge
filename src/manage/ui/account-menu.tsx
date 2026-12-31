import type { Config } from '../../config'
import type { Member } from '../../core'
import { messages } from '../../i18n'
import { languagePath } from '../../language'
import { offersSchemeChoice, schemePath } from '../../scheme'
import { avatarInitials } from './avatar'
import { delegatedAccountLabels } from './delegated-account-labels'
import { currentPlace, type ManagementPlace } from './management-places'

const languages = [
  ['fr', 'Français', 'FR'],
  ['en', 'English', 'EN'],
] as const

const schemes = [
  ['system', 'M3 3h14v10H3zM7 17h6m-3-4v4'],
  [
    'light',
    'M13.5 10a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM10 2v2m0 12v2M2 10h2m12 0h2M4.3 4.3l1.4 1.4m8.6 8.6 1.4 1.4m0-11.4-1.4 1.4m-8.6 8.6-1.4 1.4',
  ],
  ['dark', 'M17.5 12.2A7.3 7.3 0 0 1 7.8 2.5a7.5 7.5 0 1 0 9.7 9.7z'],
] as const

export function AccountMenu({
  config,
  member,
  unconfirmed,
  path,
  places,
  place,
}: {
  config: Config
  member: Member
  unconfirmed: boolean
  path: string
  places: ManagementPlace[]
  place: 'tray' | 'drawer'
}) {
  const t = messages(config)
  const id = `forge-account-menu-${place}`
  const membership = unconfirmed ? null : `${t.roles[member.role]} · ${t.affiliations[member.affiliation]}`
  const delegated = config.authority.mode === 'delegated' && delegatedAccountLabels(config)
  return (
    <div class="forge-account">
      <button type="button" class="forge-account__trigger" popovertarget={id}>
        <span class="forge-avatar" aria-hidden="true" dir="auto">
          {avatarInitials(member.name)}
        </span>
        <span class="forge-account__identity">
          <span class="forge-account__name" dir="auto">
            {member.name}
          </span>
          {membership && <span class="forge-account__role">{membership}</span>}
        </span>
        <svg class="forge-account__chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
          <path d="m5 6 3-3 3 3m-6 4 3 3 3-3" fill="none" stroke="currentColor" />
        </svg>
      </button>
      <div id={id} class="forge-account-menu" popover="auto">
        <div class="forge-account-menu__header">
          <span class="forge-account__name" dir="auto">
            {member.name}
          </span>
          {member.email !== null && (
            <span class="forge-account-menu__email" dir="auto">
              {member.email}
            </span>
          )}
          {membership && <span class="forge-account__role">{membership}</span>}
        </div>
        {member.status === 'active' && (
          <>
            {places.map(({ href, label }) => (
              <a class="forge-account-menu__item" href={href} aria-current={currentPlace(href, path)}>
                {label}
              </a>
            ))}
            {delegated && (
              <a
                class="forge-account-menu__item"
                href="/account"
                aria-current={path === '/account' ? 'page' : undefined}
              >
                {delegated.access}
              </a>
            )}
            <a
              class="forge-account-menu__item"
              href="/connect"
              aria-current={path === '/connect' ? 'page' : undefined}
            >
              {t.connect}
            </a>
            {/* Delegated, anyone may withdraw a connection or token they already hold. */}
            {delegated && (
              <a
                class="forge-account-menu__item"
                href="/connections"
                aria-current={path === '/connections' ? 'page' : undefined}
              >
                {delegated.connections}
              </a>
            )}
            {(member.affiliation === 'internal' || delegated) && (
              <a
                class="forge-account-menu__item"
                href="/tokens"
                aria-current={path === '/tokens' ? 'page' : undefined}
              >
                {t.tokens}
              </a>
            )}
          </>
        )}
        {offersSchemeChoice(config) && (
          <form action={schemePath} method="post">
            <fieldset class="forge-account-menu__group">
              <legend>{t.tray.scheme.label}</legend>
              {schemes.map(([value, icon]) => (
                <button
                  type="submit"
                  name="scheme"
                  value={value}
                  aria-label={t.tray.scheme[value]}
                  title={t.tray.scheme[value]}
                  aria-pressed={(config.scheme ?? 'system') === value ? 'true' : 'false'}
                >
                  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
                    <path
                      d={icon}
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
              ))}
            </fieldset>
          </form>
        )}
        <form class="forge-language-switch" action={languagePath} method="post">
          <fieldset class="forge-account-menu__group">
            <legend>{t.language}</legend>
            {languages.map(([value, label, code]) => (
              <button
                class="forge-language-switch__button"
                type="submit"
                name="language"
                value={value}
                lang={value}
                aria-label={label}
                aria-pressed={config.locale === value ? 'true' : 'false'}
              >
                {code}
              </button>
            ))}
          </fieldset>
        </form>
        <hr class="forge-account-menu__separator" />
        <form action="/logout" method="post">
          <button class="forge-account-menu__item" type="submit">
            {t.signOut}
          </button>
        </form>
      </div>
    </div>
  )
}
