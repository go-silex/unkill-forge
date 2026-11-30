import type { Context } from 'hono'
import { html, raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Config, Runtime } from '../../config'
import type { BrowserSession } from '../../core'
import { hasPendingMembers, isAdmin } from '../../core/admin'
import type { CatalogueAccess } from '../../core/catalogue'
import { putUiFlash, takeUiFlash } from '../../core/ui-flash'
import { messages } from '../../i18n'
import { avatarInitials } from './avatar'
import { CopyField, copyScript } from './copy'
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
  variant: CatalogueAccess | 'current' | 'entry' | 'ok' | 'warn' | 'muted'
  children: Child
}) {
  return <span class={`forge-badge forge-badge--${variant}`}>{children}</span>
}

export function AccessBadge({ access, label }: { access: CatalogueAccess; label: string }) {
  return <Badge variant={access}>{label}</Badge>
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

// `recorded`: the action committed. A refused one changed nothing, so a failed notice keeps the 503 for a retry.
export async function flash(
  c: UiContext,
  session: BrowserSession,
  location: string,
  message: string,
  { secret, recorded = false }: { secret?: string; recorded?: boolean } = {},
) {
  const { pathname, search, hash } = new URL(location, c.env.config.manageOrigin)
  const path = pathname + search
  let id: string
  try {
    id = await putUiFlash(c.env, session, path, message, secret)
  } catch (error) {
    if (!recorded) throw error
    // Report the committed action instead of a 503 that invites repeating it; never show its secret here.
    console.error('Forge notice unavailable', error instanceof Error ? error.name : 'unknown')
    const t = messages(c.env.config).recorded
    return page(
      c,
      session,
      t.title,
      <Notice config={c.env.config} tone="warn">
        <p>{t.body}</p>
        {pageLink(path, t.list)}
      </Notice>,
    )
  }
  return c.redirect(`${path}${search ? '&' : '?'}flash-id=${id}${hash}`, 303)
}

// The badge is optional: when its query fails, the page and its one-time notice render without it.
async function pendingBadge(db: D1Database, member: BrowserSession['member']) {
  if (!isAdmin(member)) return false
  try {
    return await hasPendingMembers(db)
  } catch (error) {
    console.error('Forge pending-members badge unavailable', error instanceof Error ? error.name : 'unknown')
    return false
  }
}

async function navigationFlash(c: UiContext, session: BrowserSession) {
  const request = c.req.raw
  if (
    request.method !== 'GET' ||
    request.headers.get('Sec-Fetch-Mode') !== 'navigate' ||
    request.headers.get('Sec-Fetch-Dest') !== 'document'
  )
    return null

  const { pathname, search } = new URL(request.url)
  // Keep the exact spelling and order of the remaining query, rather than re-encoding it.
  const query = search.slice(1).split('&')
  const index = query.findIndex((part) => part.startsWith('flash-id='))
  if (index === -1) return null
  const id = query[index].slice('flash-id='.length)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) return null
  query.splice(index, 1)
  return takeUiFlash(c.env, session, id, query.length ? `${pathname}?${query.join('&')}` : pathname)
}

export async function page(
  c: UiContext,
  session: BrowserSession,
  title: string,
  children: Child,
  options?: PageHead & { beforeTitle?: Child },
) {
  const { config, env } = c.env
  const t = messages(config)
  const { member } = session
  const [notice, pendingMembers] = await Promise.all([
    navigationFlash(c, session),
    pendingBadge(env.DB, member),
  ])
  const secret = notice?.secret
  return c.html(
    html`<!doctype html>${(
      <ManageShell
        config={config}
        title={title}
        member={member}
        path={c.req.path}
        pendingMembers={pendingMembers}
        {...options}
      >
        {notice && (
          <aside
            class="forge-notice"
            role="status"
            aria-label={t.notice}
            data-secret-flash={secret === undefined ? undefined : ''}
          >
            <p>{notice.message}</p>
            {secret !== undefined && <CopyField value={secret} labels={t} flash />}
          </aside>
        )}
        {children}
        <script>{raw(copyScript)}</script>
        {member.status === 'active' && <script>{raw(searchScript)}</script>}
      </ManageShell>
    )}`,
  )
}
