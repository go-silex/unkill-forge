import { roomPath } from '../../reading-room/paths'
import { type RoomPanel, roomSessionMarker } from '../../reading-room/room-marker'
import { cataloguePath } from './catalogue-page'

// Where the forms of a document post and the page they return to: a panel of its room or, without one,
// the separate page that #450 retires.
export function documentPlace(slug: string, panel: RoomPanel | null) {
  const base = `${cataloguePath}/${slug}`
  const query = panel ? `?panel=${panel}` : ''
  const path = panel ? roomPath(slug) : base
  // A form that crossed origins to confirm the read session would break `form-action`, so it returns to a
  // room already confirmed.
  const params = new URLSearchParams(panel ? { [roomSessionMarker]: '1', panel } : {})
  return {
    panel,
    path,
    params,
    view: panel ? `${path}?${params}` : path,
    action: `${base}${query}`,
    access: `${base}/access${query}`,
    owner: `${base}/owner${query}`,
    links: `${base}/share-links`,
  }
}
export type DocumentPlace = ReturnType<typeof documentPlace>

// The address of a panel, for a link from any other page.
export const roomPanelPath = (slug: string, panel: RoomPanel) => `${roomPath(slug)}?panel=${panel}`
