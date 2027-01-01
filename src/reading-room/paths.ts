import { artefactSlug } from '../core/artefact-head'
import { roomSessionMarker } from './room-marker'

export const guestPrefix = '/_forge/guest/'
export const roomSessionPrefix = '/_forge/room-session/'
export const sessionHintParam = '_forge_session'

export const roomPath = (slug: string) => `/view/${slug}`
export const guestPath = (slug: string) => `${guestPrefix}${slug}/`
export const roomSessionPath = (slug: string) => `${roomSessionPrefix}${slug}/`

// Callers dispatch on the literal prefix before parsing the slug.
export function framedSlug(pathname: string, prefix: string) {
  const slug = pathname.slice(prefix.length, -1)
  return pathname.endsWith('/') && artefactSlug.test(slug) ? slug : null
}

export function roomContinuation(path: string, manageOrigin: string) {
  if (!path.startsWith(roomSessionPrefix)) return null
  const queryAt = path.indexOf('?')
  const pathname = queryAt === -1 ? path : path.slice(0, queryAt)
  const slug = framedSlug(pathname, roomSessionPrefix)
  if (!slug) return null
  const room = new URL(roomPath(slug), manageOrigin)
  room.search = queryAt === -1 ? '' : path.slice(queryAt)
  room.searchParams.set(roomSessionMarker, '1')
  return room.href
}
