import { type CataloguePlace, cataloguePlace } from '../catalogue-place'

export function startBar(
  window: Window,
  document: Document,
  frame: HTMLIFrameElement,
  focusDocument: () => void,
) {
  const panel = document.getElementById('forge-room-panel') as HTMLElement
  const comment = document.getElementById('forge-room-comment') as HTMLAnchorElement
  const close = document.getElementById('forge-room-panel-close') as HTMLAnchorElement
  const back = document.getElementById('forge-room-back') as HTMLAnchorElement
  const fullscreen = document.getElementById('forge-room-fullscreen') as HTMLElement

  // The links work alone; without a reload the document also keeps its slide and selection.
  const toggle = (event: MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const open = panel.hidden
    const url = new URL(window.location.href)
    if (open) url.searchParams.set('panel', 'comments')
    else url.searchParams.delete('panel')
    window.history.replaceState(window.history.state, '', url.href)
    panel.hidden = !open
    comment.setAttribute('aria-expanded', String(open))
    url.searchParams.set('panel', 'comments')
    comment.href = open ? close.href : url.href
    if (open) document.getElementById('forge-room-panel-title')!.focus()
    else comment.focus()
  }
  comment.addEventListener('click', toggle)
  close.addEventListener('click', toggle)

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
