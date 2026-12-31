import { roomPath } from '../../reading-room/paths'
import { type RoomPanel, roomSessionMarker } from '../../reading-room/room-marker'
import { cataloguePath } from './catalogue-page'

// A panel of a document's room: where its forms post, and the address they return to.
export function documentPlace(slug: string, panel: RoomPanel) {
  const base = `${cataloguePath}/${slug}`
  const path = roomPath(slug)
  // A form that crossed origins to confirm the read session would break `form-action`, so it returns to a
  // room already confirmed.
  const params = new URLSearchParams({ [roomSessionMarker]: '1', panel })
  return {
    path,
    params,
    view: `${path}?${params}`,
    action: `${base}?panel=${panel}`,
    access: `${base}/access`,
    owner: `${base}/owner?panel=details`,
    links: `${base}/share-links`,
  }
}
export type DocumentPlace = ReturnType<typeof documentPlace>

// The address of a panel, for a link from any other page.
export const roomPanelPath = (slug: string, panel: RoomPanel) => `${roomPath(slug)}?panel=${panel}`
