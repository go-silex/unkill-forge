import type { BrowserSession } from '../../core'
import type { Actor } from '../../core/actor-projection'
import { type DelegatedLinkNotice, putUiFlash } from '../../core/ui-flash'
import { messages } from '../../i18n'
import { Notice, page, pageLink, type UiContext } from './page'

type FlashOptions = {
  secret?: string
  // Delegated, a new share link, whose URL the next page reveals on its own facts.
  link?: DelegatedLinkNotice
  artefactId?: string
  groupId?: string
  // The action committed. A refused one changed nothing, so a failed notice keeps the 503 for a retry.
  recorded?: boolean
  // The list a recorded action links to when its notice fails; defaults to `location`.
  list?: string
  // The operation's actor: delegated, the fallback page shows its facts, never the local member's.
  actor?: Actor
}

export async function flash(
  c: UiContext,
  session: BrowserSession,
  location: string,
  message: string,
  { secret, link, artefactId, groupId, recorded = false, list, actor }: FlashOptions = {},
) {
  const { pathname, search, hash } = new URL(location, c.env.config.manageOrigin)
  const path = pathname + search
  let id: string
  try {
    id = await putUiFlash(c.env, session, path, message, secret, artefactId, groupId, link)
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
        {pageLink(list ?? path, t.list)}
      </Notice>,
      { actor },
    )
  }
  return c.redirect(`${path}${search ? '&' : '?'}flash-id=${id}${hash}`, 303)
}
