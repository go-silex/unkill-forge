import { type CataloguePlace, cataloguePlace } from '../catalogue-place'
import { type RoomPanel, roomPanels, roomSessionMarker } from '../room-marker'

export function startBar(
  window: Window,
  document: Document,
  frame: HTMLIFrameElement,
  focusDocument: () => void,
) {
  const back = document.getElementById('forge-room-back') as HTMLAnchorElement
  const fullscreen = document.getElementById('forge-room-fullscreen') as HTMLElement

  // The links work alone; without a reload the document also keeps its slide and selection, and the
  // comments keep what is being typed.
  const panels = roomPanels.map((name) => {
    const panel = document.getElementById(`forge-room-panel-${name}`) as HTMLElement
    const link = document.getElementById(`forge-room-${name}`) as HTMLAnchorElement
    const close = document.getElementById(`forge-room-panel-${name}-close`) as HTMLAnchorElement
    return { name, panel, link, close }
  })
  const show = (opened: RoomPanel | null, closed: string) => {
    const address = (name: RoomPanel | null) => {
      const url = new URL(closed, window.location.href)
      if (name) url.searchParams.set('panel', name)
      return url
    }
    const current = address(opened)
    current.searchParams.delete(roomSessionMarker)
    window.history.replaceState(window.history.state, '', current.href)
    for (const { name, panel, link } of panels) {
      const open = name === opened
      panel.hidden = !open
      link.setAttribute('aria-expanded', String(open))
      link.href = open ? closed : address(name).href
    }
  }
  for (const { name, panel, link, close } of panels) {
    const toggle = (event: MouseEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      const open = panel.hidden
      show(open ? name : null, close.href)
      if (open) document.getElementById(`forge-room-panel-${name}-title`)!.focus()
      else link.focus()
    }
    link.addEventListener('click', toggle)
    close.addEventListener('click', toggle)
  }

  // The former page of a document kept its anchors: open the panel that now holds the part one names.
  const named = document.getElementById(window.location.hash.slice(1))?.closest('.forge-room__panel')
  const holder = panels.find(({ panel }) => panel.hidden && panel === named)
  if (holder) show(holder.name, holder.close.href)

  // A browser that shows only video full screen, as on iPhone, gets no button.
  fullscreen.hidden = !document.fullscreenEnabled
  fullscreen.addEventListener('click', () => {
    void frame.requestFullscreen().then(focusDocument)
  })

  // Last: a browser that denies storage throws here, and only loses the way back.
  const saved = window.sessionStorage.getItem(cataloguePlace)
  if (saved) {
    const place = JSON.parse(saved) as CataloguePlace
    back.href = place.url
    back.addEventListener('click', () => {
      window.sessionStorage.setItem(cataloguePlace, JSON.stringify({ ...place, returning: true }))
    })
  }
}
