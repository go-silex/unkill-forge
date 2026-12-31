import type { Context } from 'hono'
import { html, raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Config, Runtime } from '../../config'
import type { BrowserSession, Member } from '../../core'
import { type Actor, isDelegated } from '../../core/actor-projection'
import type { CatalogueAccess, CatalogueEntry } from '../../core/catalogue'
import { canPublish } from '../../core/creation-context'
import { type Folder, readableFolders } from '../../core/folders'
import { type AdminTranslate, messages } from '../../i18n'
import { audienceLabel } from './artefact-labels'
import { avatarInitials } from './avatar'
import { copyScript } from './copy'
import { FlashNotice } from './flash-notice'
import { managedGroupsLink, navigationFlash, pendingBadge } from './page-navigation'
import { searchScript } from './search-script'
import { ManageShell, type PageHead } from './shell'

export type UiContext = Context<{ Bindings: Runtime }>

type Sheet = { title: string; body?: string; label: string; cancel: string }

export function Action({
  action,
  label,
  fields,
  variant,
  confirm,
  sheet,
  path,
  children,
}: {
  action: string
  label: string
  fields?: Record<string, string | number>
  variant?: 'primary' | 'danger'
  confirm?: Sheet & { body: string }
  sheet?: Sheet
  path?: string
  children?: Child
}) {
  const inputs = fields
    ? Object.entries(fields).map(([name, value]) => <input type="hidden" name={name} value={value} />)
    : null
  const buttonClass = variant ? `forge-button forge-button--${variant}` : 'forge-button'
  const panel = confirm ?? sheet
  if (panel) {
    const id = `forge-sheet-${crypto.randomUUID()}`
    const titleId = `${id}-title`
    const bodyId = `${id}-body`
    return (
      <div class="forge-action">
        <button type="button" class={buttonClass} popovertarget={id}>
          {label}
        </button>
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Both dialog and alertdialog support the label and description. */}
        <div
          id={id}
          class="forge-sheet"
          popover="auto"
          role={confirm ? 'alertdialog' : 'dialog'}
          aria-labelledby={titleId}
          aria-describedby={panel.body ? bodyId : undefined}
        >
          <h2 id={titleId} class="forge-sheet__title">
            {panel.title}
          </h2>
          {panel.body && (
            <p id={bodyId} class="forge-sheet__body">
              {panel.body}
            </p>
          )}
          <form class="forge-sheet__actions" method="post" action={path}>
            {inputs}
            {confirm ? children : <div class="forge-sheet__fields">{children}</div>}
            <button
              type="button"
              class="forge-button"
              popovertarget={id}
              popovertargetaction="hide"
              autofocus
            >
              {panel.cancel}
            </button>
            <button
              type="submit"
              class={`forge-button forge-button--${confirm ? 'danger-solid' : 'primary'}`}
              name="action"
              value={action}
            >
              {panel.label}
            </button>
          </form>
        </div>
      </div>
    )
  }
  return (
    <form class="forge-action" action={path} method="post">
      {inputs}
      {children}
      <button class={buttonClass} type="submit" name="action" value={action}>
        {label}
      </button>
    </form>
  )
}

export function pageLink(href: string, label: string) {
  return (
    <p>
      <a class="forge-page-link" href={href}>
        {label}
      </a>
    </p>
  )
}

export function Badge({
  variant,
  children,
}: {
  variant: CatalogueAccess | 'entry' | 'ok' | 'warn' | 'muted'
  children: Child
}) {
  return <span class={`forge-badge forge-badge--${variant}`}>{children}</span>
}

export function AudienceBadges({
  config,
  scope,
  shared,
  t,
  groupsKnown,
}: {
  config: Config
  scope: CatalogueEntry['visibility']
  shared: boolean
  t: AdminTranslate
  groupsKnown?: boolean
}) {
  return (
    <>
      <Badge variant={scope}>{audienceLabel(config, t, scope, groupsKnown)}</Badge>
      {shared && (
        <>
          {' '}
          <Badge variant="shared">{t('shared')}</Badge>
        </>
      )}
    </>
  )
}

export function Avatar({ name }: { name: string }) {
  return (
    <span class="forge-avatar" aria-hidden="true" dir="auto">
      {avatarInitials(name)}
    </span>
  )
}

export type TableColumn = string | { secondary: string } | { folded: string }

export function Fold({ label, children }: { label?: string; children: Child }) {
  return (
    <span class="forge-fold" hidden>
      {label && <strong>{label}: </strong>}
      {children}
    </span>
  )
}

export function Table({ columns, children }: { columns: TableColumn[]; children: Child }) {
  return (
    <div class="forge-table-scroll" tabindex={0}>
      <table class="forge-table">
        <thead>
          <tr>
            {columns.map((column) => {
              if (typeof column === 'string') return <th scope="col">{column}</th>
              const folded = 'folded' in column
              return (
                <th scope="col" class={folded ? 'forge-col--folded' : 'forge-col--secondary'}>
                  {folded ? column.folded : column.secondary}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Notice({
  config,
  tone,
  title,
  children,
}: {
  config: Config
  tone: 'info' | 'success' | 'warn' | 'error'
  title?: string
  children: Child
}) {
  return (
    <div
      class={`forge-notice forge-notice--${tone}`}
      role={tone === 'warn' || tone === 'error' ? 'alert' : 'status'}
    >
      <span class="forge-sr-only">{messages(config).noticeTone[tone]}: </span>
      {title && <strong>{title}</strong>}
      {children}
    </div>
  )
}

export async function page(
  c: UiContext,
  session: BrowserSession,
  title: string,
  children: Child,
  {
    beforeTitle,
    flashArtefactId,
    flashGroupId,
    actor,
    folders,
    ...head
  }: PageHead & {
    beforeTitle?: Child
    flashArtefactId?: string
    flashGroupId?: string
    // The operation's actor, when the page is one.
    actor?: Actor
    // The folders the page has already read for this actor.
    folders?: readonly Folder[]
  } = {},
) {
  const { config, env } = c.env
  // Delegated, the shell shows the operation's facts, not the local row. Approvals and local group
  // management decide with the local member, so they are not shown there; a notice binds only the
  // session, and that of a new share link also this page's own decision (`takeUiFlash`).
  const delegated = actor && isDelegated(actor) ? actor.delegated : null
  // A delegated page without an operation, such as one's own tokens, knows no rights and claims none.
  const unconfirmed = !delegated && config.authority.mode === 'delegated'
  const member: Member =
    delegated || unconfirmed
      ? {
          ...session.member,
          status: 'active',
          affiliation: delegated?.affiliation ?? 'external',
          role: delegated?.admin ? 'admin' : 'member',
        }
      : session.member
  const reader = delegated || unconfirmed ? actor : member.status === 'active' ? member : undefined
  const [listed, notice, pendingMembers, hasManagedGroups] = await Promise.all([
    folders ?? (reader ? readableFolders(c.env, reader) : []),
    ...(delegated || unconfirmed
      ? ([navigationFlash(c, session, flashArtefactId, undefined, actor), false, false] as const)
      : ([
          navigationFlash(c, session, flashArtefactId, flashGroupId),
          pendingBadge(env.DB, member),
          managedGroupsLink(env.DB, member),
        ] as const)),
  ])
  return c.html(
    html`<!doctype html>${(
      <ManageShell
        config={config}
        title={title}
        member={member}
        unconfirmed={unconfirmed}
        path={c.req.path}
        pendingMembers={pendingMembers}
        hasManagedGroups={hasManagedGroups}
        publisher={canPublish(actor ?? member)}
        beforeTitle={beforeTitle}
        folders={listed}
        {...head}
      >
        {notice && <FlashNotice notice={notice} config={config} />}
        {children}
        <script>{raw(copyScript)}</script>
        {member.status === 'active' && <script>{raw(searchScript)}</script>}
      </ManageShell>
    )}`,
  )
}
