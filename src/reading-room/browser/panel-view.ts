import { type Comment, may, type Place, replyId, type Thread, type Viewer } from './panel-model'

export type PanelForm = HTMLFormElement & {
  elements: HTMLFormControlsCollection & {
    body: HTMLTextAreaElement
    'forge-comment-target': HTMLSelectElement
    // Rendered only when someone outside the team can read the document.
    'forge-comment-outside'?: HTMLInputElement
  }
}
export type Labels = Record<string, string> & { errors: Record<string, string> }
export const fill = (template: string, values: Record<string, string | number>): string =>
  String(template).replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : match,
  )

export function createPanelView(
  document: Document,
  root: HTMLElement,
  labels: Labels,
  state: { viewer: Viewer | null; comments: Map<string, Comment> },
  error: HTMLElement,
) {
  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Record<string, unknown>,
    ...children: (Node | null)[]
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag)
    for (const [name, value] of Object.entries(attributes || {})) {
      if (value === undefined || value === null || value === false) continue
      if (name === 'text') node.textContent = String(value)
      else node.setAttribute(name, value === true ? '' : String(value))
    }
    for (const child of children) if (child) node.append(child)
    return node
  }
  const control = (action: string, label: string, data?: Record<string, string>) =>
    el(
      'button',
      Object.assign({ type: 'button', class: 'forge-button', 'data-action': action, text: label }, data),
    )
  const dateFormat = (() => {
    const options = { dateStyle: 'medium', timeStyle: 'short' } as const
    try {
      return new Intl.DateTimeFormat(
        root.dataset.locale,
        Object.assign({ timeZone: root.dataset.timeZone }, options),
      )
    } catch {
      return new Intl.DateTimeFormat(root.dataset.locale, options)
    }
  })()
  function textForm(kind: string, id: string, value: string, readers?: string) {
    const label = kind === 'reply' ? labels.reply : labels.edit
    const body = el('textarea', {
      name: 'body',
      rows: 3,
      maxlength: 5000,
      required: true,
      'aria-label': label,
    })
    body.value = value
    return el(
      'form',
      { class: 'forge-comments__form', 'data-form': kind, 'data-id': id },
      body,
      readers ? el('p', { class: 'forge-comments__readers', text: readers }) : null,
      el(
        'div',
        { class: 'forge-comments__buttons' },
        el('button', {
          type: 'submit',
          class: 'forge-button forge-button--primary',
          text: kind === 'reply' ? labels.send : labels.save,
        }),
        control('cancel', labels.cancel),
      ),
    )
  }
  function commentNode(comment: Comment): HTMLElement {
    if (comment.deleted)
      return el(
        'article',
        { class: 'forge-comment forge-comment--deleted' },
        el('p', { text: labels.deleted }),
      )
    const head = el(
      'p',
      { class: 'forge-comment__head' },
      el('strong', { text: comment.author.name }),
      comment.author.kind === 'bot' ? el('span', { class: 'forge-badge', text: labels.bot }) : null,
      el('time', {
        datetime: new Date(comment.createdAt).toISOString(),
        text: dateFormat.format(comment.createdAt),
      }),
      comment.editedAt === null ? null : el('span', { class: 'forge-comment__edited', text: labels.edited }),
    )
    const actions = el(
      'div',
      { class: 'forge-comment__actions' },
      may(state.viewer, 'edit', comment) ? control('edit', labels.edit, { 'data-id': comment.id }) : null,
      may(state.viewer, 'delete', comment)
        ? control('delete', labels.delete, { 'data-id': comment.id })
        : null,
    )
    return el(
      'article',
      { class: 'forge-comment', 'data-comment': comment.id },
      head,
      el('p', { class: 'forge-comment__body', text: comment.body }),
      actions.childElementCount ? actions : null,
    )
  }
  function threadNode(thread: Thread): HTMLElement {
    const target = thread.target || {}
    const meta = el(
      'p',
      { class: 'forge-thread__meta' },
      el('button', {
        type: 'button',
        class: 'forge-thread__place',
        'data-action': 'show',
        'data-thread': thread.id,
      }),
      state.viewer && state.viewer.affiliation === 'internal'
        ? el('span', { class: 'forge-badge', text: labels[thread.scope] })
        : null,
      thread.status === 'resolved' && thread.resolvedBy
        ? el('span', {
            class: 'forge-badge forge-badge--ok',
            text: fill(labels.resolvedBy, { name: thread.resolvedBy.name }),
          })
        : null,
    )
    const quote = target.quote
      ? el('blockquote', { class: 'forge-thread__quote', text: target.quote.exact })
      : null
    const replies = thread.replies.length
      ? el(
          'ol',
          { class: 'forge-thread__replies' },
          ...thread.replies.map((reply) => el('li', {}, commentNode(reply))),
        )
      : null
    const to = replyId(thread)
    const next = thread.status === 'open' ? 'resolved' : 'open'
    const actions = el(
      'div',
      { class: 'forge-thread__actions' },
      to ? control('reply', labels.reply, { 'data-thread': thread.id }) : null,
      may(state.viewer, 'status', thread)
        ? control('status', next === 'resolved' ? labels.resolve : labels.reopen, {
            'data-id': thread.id,
            'data-status': next,
          })
        : null,
    )
    const readers = thread.scope === 'internal' ? labels.replyInternal : labels.replyShared
    const reply = to ? textForm('reply', to, '', readers) : null
    if (reply) reply.hidden = true
    return el(
      'li',
      { class: 'forge-thread', 'data-thread': thread.id, 'data-status': thread.status },
      meta,
      quote,
      commentNode(thread),
      replies,
      actions,
      reply,
    )
  }
  function placeThread(node: HTMLElement, place: Place) {
    const button = node.querySelector<HTMLButtonElement>('.forge-thread__place')!
    const label =
      place.kind === 'slide'
        ? fill(labels.slide, { n: place.index })
        : place.kind === 'elsewhere'
          ? place.path
            ? fill(labels.elsewhere, { path: place.path })
            : labels.entry
          : labels[place.kind]
    if (button.textContent !== label) button.textContent = label
    button.disabled = place.kind !== 'slide' && place.kind !== 'passage'
    node.dataset.place = place.kind
  }
  function show(list: HTMLElement, nodes: HTMLElement[]) {
    const current = [...list.children]
    if (current.length === nodes.length && current.every((node, at) => node === nodes[at])) return
    list.replaceChildren(...nodes)
  }
  function openEdit(id: string) {
    const article = root.querySelector<HTMLElement>('[data-comment="' + CSS.escape(id) + '"]')
    const comment = state.comments.get(id)
    if (!article || !comment || article.querySelector('form')) return
    for (const child of article.children)
      if (!child.classList.contains('forge-comment__head')) (child as HTMLElement).hidden = true
    const form = textForm('edit', id, comment.body)
    article.append(form)
    ;(form.elements as HTMLFormControlsCollection & { body: HTMLTextAreaElement }).body.focus()
  }
  function closeForm(form: HTMLFormElement) {
    if (form.dataset.form === 'reply') {
      form.hidden = true
      form.reset()
      return
    }
    const article = form.parentElement!
    form.remove()
    for (const child of article.children) (child as HTMLElement).hidden = false
  }
  function showError(code: string) {
    error.textContent = code
      ? Object.hasOwn(labels.errors, code)
        ? labels.errors[code]
        : labels.errors.unavailable
      : ''
    error.hidden = !code
  }
  return { threadNode, placeThread, show, openEdit, closeForm, showError }
}
