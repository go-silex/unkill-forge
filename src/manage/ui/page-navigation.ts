import type { BrowserSession } from '../../core'
import type { Actor } from '../../core/actor-projection'
import { hasPendingMembers, isAdmin } from '../../core/admin'
import { hasManagedGroups } from '../../core/groups'
import { takeUiFlash } from '../../core/ui-flash'
import type { UiContext } from './page'

// Navigation indicators are optional; a failed lookup must not hide a one-use notice.
export async function pendingBadge(db: D1Database, member: BrowserSession['member']) {
  if (!isAdmin(member)) return false
  try {
    return await hasPendingMembers(db)
  } catch (error) {
    console.error('Forge pending-members badge unavailable', error instanceof Error ? error.name : 'unknown')
    return false
  }
}

export async function managedGroupsLink(db: D1Database, member: BrowserSession['member']) {
  if (member.status !== 'active' || member.affiliation !== 'external') return false
  try {
    return await hasManagedGroups(db, member.id)
  } catch (error) {
    console.error(
      'Forge managed groups navigation unavailable',
      error instanceof Error ? error.name : 'unknown',
    )
    return false
  }
}

export async function navigationFlash(
  c: UiContext,
  session: BrowserSession,
  artefactId?: string,
  groupId?: string,
  actor?: Actor,
) {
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
  return takeUiFlash(
    c.env,
    session,
    id,
    query.length ? `${pathname}?${query.join('&')}` : pathname,
    artefactId,
    groupId,
    actor,
  )
}
