import type { Config } from '../../config'
import type { Member } from '../../core'
import { messages } from '../../i18n'
import { languagePath } from '../../language'
import { avatarInitials } from './avatar'

const languages = [
  ['fr', 'Français', 'FR'],
  ['en', 'English', 'EN'],
] as const

export function AccountMenu({
  config,
  member,
  path,
  place,
}: {
  config: Config
  member: Member
  path: string
  place: 'tray' | 'drawer'
}) {
  const t = messages(config)
  const id = `forge-account-menu-${place}`
  const role = t.roles[member.role]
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
          <span class="forge-account__role">{role}</span>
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
          <span class="forge-account__role">{role}</span>
        </div>
        {member.status === 'active' && (
          <>
            <a
              class="forge-account-menu__item"
              href="/connect"
              aria-current={path === '/connect' ? 'page' : undefined}
            >
              {t.connect}
            </a>
            {member.role !== 'viewer' && (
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
