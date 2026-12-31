export const roomSessionMarker = '_forge_room'

// The panels of a document, by the value of `?panel=` that opens each.
export const roomPanels = ['comments', 'share', 'details'] as const
export type RoomPanel = (typeof roomPanels)[number]
export const roomPanel = (value: string | null | undefined): RoomPanel | null =>
  roomPanels.find((panel) => panel === value) ?? null
