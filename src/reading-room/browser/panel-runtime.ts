import { panelApi } from './panel-api'
import { listenToGuest } from './panel-messages'
import {
  arrange,
  type Comment,
  type Current,
  type KnownOrigin,
  keepOrigins,
  originOn,
  type Page,
  placementOf,
  type SlideTarget,
  slideTarget,
  type Thread,
  type Viewer,
  wholeArtefact,
} from './panel-model'
import { createPanelView, fill, type Labels, type PanelForm } from './panel-view'
import type { AnchorResult, SelectionInput } from './panel-wire'

type PanelError = Error & { code: string }

export function startPanel(document: Document, window: Window, fetch: typeof globalThis.fetch): void {
  const panel = document.getElementById('forge-comments-panel')
  const guest = document.getElementById('forge-room-guest') as HTMLIFrameElement | null
  if (!panel || !guest) return
  const root: HTMLElement = panel
  const frame: HTMLIFrameElement = guest
  const labels = JSON.parse(root.dataset.labels!) as Labels
  const readOrigin = new URL(frame.src).origin
  const ui = {
    list: root.querySelector<HTMLElement>('.forge-comments__threads')!,
    empty: root.querySelector<HTMLElement>('.forge-comments__empty')!,
    orphanSection: root.querySelector<HTMLElement>('.forge-comments__orphans')!,
    orphans: root.querySelector<HTMLElement>('.forge-comments__orphans ol')!,
    error: root.querySelector<HTMLElement>('.forge-comments__error')!,
    status: root.querySelector<HTMLElement>('.forge-comments__status')!,
    composer: root.querySelector<PanelForm>('.forge-comments__composer')!,
    quote: root.querySelector<HTMLElement>('[data-selection]')!,
  }
  const state: {
    viewer: Viewer | null
    threads: Thread[]
    comments: Map<string, Comment>
    nodes: Map<string, { signature: string; node: HTMLElement }>
    missing: Set<string>
    origins: Map<string, KnownOrigin>
    results: Map<string, AnchorResult>
    handles: Map<string, string>
    byHandle: Map<string, string>
    next: number
    doc: { path: string; revision: number; slides: { index: number; title: string; key?: string }[] } | null
    current: Current | null
    selection: SelectionInput | null
    busy: boolean
  } = {
    viewer: null,
    threads: [],
    comments: new Map(),
    nodes: new Map(),
    missing: new Set(),
    origins: new Map(),
    results: new Map(),
    handles: new Map(),
    byHandle: new Map(),
    next: 1,
    doc: null,
    current: null,
    selection: null,
    busy: false,
  }
  const { threadNode, placeThread, show, openEdit, closeForm, showError } = createPanelView(
    document,
    root,
    labels,
    state,
    ui.error,
  )
  const post = (message: object) =>
    frame.contentWindow!.postMessage(Object.assign({ forge: 1 }, message), readOrigin)
  const checked = (name: string) =>
    root.querySelector<HTMLInputElement>('input[name="' + name + '"]:checked')!.value
  const option = (name: string, value: string) =>
    root.querySelector<HTMLInputElement>('input[name="' + name + '"][value="' + value + '"]')!
  const targetControl = ui.composer.elements['forge-comment-target']
  const scopeControl = ui.composer.elements['forge-comment-scope']
  function handleOf(id: string) {
    let handle = state.handles.get(id)
    if (!handle) {
      handle = 'h' + state.next++
      state.handles.set(id, handle)
      state.byHandle.set(handle, id)
    }
    return handle
  }
  const anchorOf = (thread: Thread, shown: number) => ({
    handle: handleOf(thread.id),
    target: thread.target,
    origin: originOn(shown, thread, state.origins.get(thread.id)),
  })
  function highlight() {
    if (!state.doc) return
    const { revision } = state.doc
    const anchors = state.threads
      .filter((thread) => !wholeArtefact(thread.target))
      .map((thread) => anchorOf(thread, revision))
    for (let at = 0; at < anchors.length; at += 2000)
      post({ type: 'highlight', anchors: anchors.slice(at, at + 2000) })
  }
  function render() {
    const slides = Boolean(state.doc && state.doc.slides.length)
    root.querySelector<HTMLElement>('[data-filter="where"]')!.hidden = !slides
    option('forge-comments-where', 'slide').disabled = !slides
    if (!slides) option('forge-comments-where', 'all').checked = true
    const places = new Map(
      state.threads.map((thread) => [
        thread.id,
        placementOf(thread, state.results.get(thread.id), state.missing),
      ]),
    )
    const filter = { where: checked('forge-comments-where'), status: checked('forge-comments-status') }
    const view = arrange(state.threads, places, filter, state.current)
    const nodeOf = (thread: Thread) => {
      const node = state.nodes.get(thread.id)!.node
      placeThread(node, places.get(thread.id)!)
      return node
    }
    show(ui.list, view.listed.map(nodeOf))
    show(ui.orphans, view.orphaned.map(nodeOf))
    ui.empty.hidden = view.listed.length > 0 || view.orphaned.length > 0
    ui.orphanSection.hidden = view.orphaned.length === 0
    for (const [name, count] of [
      ['here', view.here],
      ['all', view.all],
      ['open', view.counts.open],
      ['resolved', view.counts.resolved],
      ['orphaned', view.orphaned.length],
    ])
      root.querySelector<HTMLElement>('[data-count="' + name + '"]')!.textContent = String(count)
    for (const node of document.querySelectorAll<HTMLElement>('[data-count="comments-total"]'))
      node.textContent = String(view.all)
  }
  function syncComposer() {
    if (state.busy) return
    const slides = Boolean(state.doc && state.doc.slides.length)
    const selection = targetControl.querySelector<HTMLOptionElement>('option[value="selection"]')!
    const slide = targetControl.querySelector<HTMLOptionElement>('option[value="slide"]')!
    selection.disabled = selection.hidden = !state.selection
    slide.disabled = slide.hidden = !slides || !state.current
    slide.textContent = state.current ? fill(labels.slide, { n: state.current.index }) : ''
    if (targetControl.selectedOptions[0].disabled)
      targetControl.value = !selection.disabled ? 'selection' : !slide.disabled ? 'slide' : 'artefact'
    ui.quote.textContent = state.selection ? state.selection.exact : ''
    ui.quote.hidden = targetControl.value !== 'selection'
    const internal = Boolean(state.viewer && state.viewer.affiliation === 'internal')
    scopeControl.querySelector<HTMLOptionElement>('option[value="internal"]')!.hidden = !internal
    targetControl.disabled = false
    scopeControl.disabled = !internal
    ui.composer.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = !state.viewer
  }
  function adopt() {
    const nodes = new Map<string, { signature: string; node: HTMLElement }>()
    state.comments = new Map()
    for (const thread of state.threads) {
      const signature = JSON.stringify([state.viewer, thread])
      const cached = state.nodes.get(thread.id)
      nodes.set(
        thread.id,
        cached && cached.signature === signature ? cached : { signature, node: threadNode(thread) },
      )
      for (const comment of [thread, ...thread.replies])
        if (!comment.deleted) state.comments.set(comment.id, comment)
    }
    state.nodes = nodes
  }
  const call = panelApi(root, fetch)
  async function refresh() {
    const threads: Thread[] = []
    const missing = new Set<string>()
    const origins = new Map<string, KnownOrigin>()
    let page: Page
    let query = ''
    do {
      page = (await call('GET', null, query)) as unknown as Page
      threads.push(...page.threads)
      keepOrigins(origins, page, state.origins, state.doc?.revision)
      for (const path of page.missingPaths) missing.add(path)
      query = typeof page.nextCursor === 'string' ? '?cursor=' + encodeURIComponent(page.nextCursor) : ''
    } while (query)
    const kept = new Set(threads.map((thread) => thread.id))
    const gone = state.threads.filter((thread) => !kept.has(thread.id) && state.handles.has(thread.id))
    if (gone.length && state.doc)
      post({ type: 'clear', handles: gone.map((thread) => state.handles.get(thread.id)) })
    if (
      page.viewer &&
      (!state.viewer ||
        state.viewer.id !== page.viewer.id ||
        state.viewer.affiliation !== page.viewer.affiliation)
    )
      scopeControl.value = page.viewer.affiliation === 'internal' ? 'internal' : 'shared'
    state.viewer = page.viewer
    state.missing = missing
    state.origins = origins
    state.threads = threads
    adopt()
    highlight()
    render()
    syncComposer()
  }
  async function act(input: object, form?: PanelForm) {
    if (state.busy) return
    state.busy = true
    root.setAttribute('aria-busy', 'true')
    targetControl.disabled = true
    scopeControl.disabled = true
    ui.composer.elements.body.readOnly = true
    ui.composer.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = true
    showError('')
    try {
      await call('POST', input)
      if (form === ui.composer) {
        form.elements.body.value = ''
        scopeControl.value = state.viewer!.affiliation === 'internal' ? 'internal' : 'shared'
      } else if (form) closeForm(form)
      await refresh()
    } catch (error) {
      showError((error as PanelError).code || 'unavailable')
    } finally {
      state.busy = false
      targetControl.disabled = false
      ui.composer.elements.body.readOnly = false
      syncComposer()
      root.removeAttribute('aria-busy')
    }
  }
  function select(id: string) {
    const thread = state.threads.find((item) => item.id === id)
    const result = state.results.get(id)
    if (!thread || !state.doc || !result || result.state !== 'anchored') return
    if (result.index) post({ type: 'goto', index: result.index })
    const anchor = anchorOf(thread, state.doc.revision)
    post({ type: 'highlight', anchors: [anchor], focus: anchor.handle })
  }
  listenToGuest(window, frame, readOrigin, state, targetControl, highlight, render, syncComposer)
  root.addEventListener('change', (event) => {
    if (/^forge-comments-(where|status)$/.test((event.target as HTMLInputElement).name)) render()
    else if (event.target === targetControl) syncComposer()
  })
  root.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]')
    if (!button || state.busy) return
    const { action, id, thread } = button.dataset
    if (action === 'show') select(thread!)
    else if (action === 'edit') openEdit(id!)
    else if (action === 'cancel') closeForm(button.closest('form')!)
    else if (action === 'status') void act({ action: 'status', id, status: button.dataset.status })
    else if (action === 'reply') {
      const form = root.querySelector<PanelForm>(
        'li[data-thread="' + CSS.escape(thread!) + '"] > form[data-form="reply"]',
      )!
      form.hidden = false
      form.elements.body.focus()
    } else if (action === 'delete' && button.dataset.confirm) void act({ action: 'delete', id })
    else if (action === 'delete') {
      button.dataset.confirm = '1'
      button.textContent = labels.confirmDelete
    }
  })
  root.addEventListener('submit', (event) => {
    event.preventDefault()
    if (state.busy || !state.viewer) return
    const form = event.target as PanelForm
    const body = form.elements.body.value
    if (form === ui.composer) {
      const input: { action: string; body: string; target?: SelectionInput | SlideTarget; scope?: string } = {
        action: 'add',
        body,
      }
      const target = targetControl.value
      if (target === 'selection' && state.selection) input.target = state.selection
      else if (target === 'slide' && state.doc && state.current)
        input.target = slideTarget(state.doc, state.current)
      input.scope = scopeControl.value
      void act(input, form)
    } else void act({ action: form.dataset.form, id: form.dataset.id, body }, form)
  })
  ui.status.textContent = labels.loading
  refresh().then(
    () => {
      ui.status.textContent = ''
    },
    (error: PanelError) => {
      ui.status.textContent = ''
      showError(error.code || 'unavailable')
    },
  )
}
