// Browser source inlined into the hashed comments panel script. No template placeholders.
// Comment text reaches the page only through textContent and form values, never as markup.
export const panelViewSource = String.raw`
const fill = (template, values) => String(template).replace(/\{(\w+)\}/g,
  (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
const el = (tag, attributes, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'text') node.textContent = String(value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
};
const control = (action, label, data) =>
  el('button', Object.assign({ type: 'button', class: 'forge-button', 'data-action': action, text: label }, data));
const dateFormat = (() => {
  const options = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(root.dataset.locale, Object.assign({ timeZone: root.dataset.timeZone }, options));
  } catch {
    return new Intl.DateTimeFormat(root.dataset.locale, options);
  }
})();
function textForm(kind, id, value) {
  const label = kind === 'reply' ? labels.reply : labels.edit;
  const body = el('textarea', { name: 'body', rows: 3, maxlength: 5000, required: true, 'aria-label': label });
  body.value = value;
  return el('form', { class: 'forge-comments__form', 'data-form': kind, 'data-id': id }, body,
    el('div', { class: 'forge-comments__buttons' },
      el('button', { type: 'submit', class: 'forge-button forge-button--primary', text: kind === 'reply' ? labels.send : labels.save }),
      control('cancel', labels.cancel)));
}
function commentNode(comment) {
  if (comment.deleted) {
    return el('article', { class: 'forge-comment forge-comment--deleted' }, el('p', { text: labels.deleted }));
  }
  const head = el('p', { class: 'forge-comment__head' },
    el('strong', { text: comment.author.name }),
    comment.author.kind === 'bot' ? el('span', { class: 'forge-badge', text: labels.bot }) : null,
    el('time', { datetime: new Date(comment.createdAt).toISOString(), text: dateFormat.format(comment.createdAt) }),
    comment.editedAt === null ? null : el('span', { class: 'forge-comment__edited', text: labels.edited }));
  const actions = el('div', { class: 'forge-comment__actions' },
    may(state.viewer, 'edit', comment) ? control('edit', labels.edit, { 'data-id': comment.id }) : null,
    may(state.viewer, 'delete', comment) ? control('delete', labels.delete, { 'data-id': comment.id }) : null);
  return el('article', { class: 'forge-comment', 'data-comment': comment.id }, head,
    el('p', { class: 'forge-comment__body', text: comment.body }),
    actions.childElementCount ? actions : null);
}
function threadNode(thread) {
  const target = thread.target || {};
  const meta = el('p', { class: 'forge-thread__meta' },
    el('button', { type: 'button', class: 'forge-thread__place', 'data-action': 'show', 'data-thread': thread.id }),
    state.viewer && state.viewer.affiliation === 'internal'
      ? el('span', { class: 'forge-badge', text: labels[thread.scope] }) : null,
    thread.status === 'resolved' && thread.resolvedBy
      ? el('span', { class: 'forge-badge forge-badge--ok', text: fill(labels.resolvedBy, { name: thread.resolvedBy.name }) })
      : null);
  const quote = target.quote ? el('blockquote', { class: 'forge-thread__quote', text: target.quote.exact }) : null;
  const replies = thread.replies.length
    ? el('ol', { class: 'forge-thread__replies' }, ...thread.replies.map((reply) => el('li', {}, commentNode(reply))))
    : null;
  const to = replyId(thread);
  const next = thread.status === 'open' ? 'resolved' : 'open';
  const actions = el('div', { class: 'forge-thread__actions' },
    to ? control('reply', labels.reply, { 'data-thread': thread.id }) : null,
    may(state.viewer, 'status', thread)
      ? control('status', next === 'resolved' ? labels.resolve : labels.reopen, { 'data-id': thread.id, 'data-status': next })
      : null);
  const reply = to ? textForm('reply', to, '') : null;
  if (reply) reply.hidden = true;
  return el('li', { class: 'forge-thread', 'data-thread': thread.id, 'data-status': thread.status },
    meta, quote, commentNode(thread), replies, actions, reply);
}
function placeThread(node, place) {
  const button = node.querySelector('.forge-thread__place');
  const label = place.kind === 'slide' ? fill(labels.slide, { n: place.index })
    : place.kind === 'elsewhere' ? (place.path ? fill(labels.elsewhere, { path: place.path }) : labels.entry)
      : labels[place.kind];
  if (button.textContent !== label) button.textContent = label;
  button.disabled = place.kind !== 'slide' && place.kind !== 'passage';
  node.dataset.place = place.kind;
}
function show(list, nodes) {
  const current = [...list.children];
  if (current.length === nodes.length && current.every((node, at) => node === nodes[at])) return;
  list.replaceChildren(...nodes);
}
function openEdit(id) {
  const article = root.querySelector('[data-comment="' + CSS.escape(id) + '"]');
  const comment = state.comments.get(id);
  if (!article || !comment || article.querySelector('form')) return;
  for (const child of article.children) if (!child.classList.contains('forge-comment__head')) child.hidden = true;
  const form = textForm('edit', id, comment.body);
  article.append(form);
  form.elements.body.focus();
}
function closeForm(form) {
  if (form.dataset.form === 'reply') {
    form.hidden = true;
    form.reset();
    return;
  }
  const article = form.parentElement;
  form.remove();
  for (const child of article.children) child.hidden = false;
}
function showError(code) {
  ui.error.textContent = code ? (Object.hasOwn(labels.errors, code) ? labels.errors[code] : labels.errors.unavailable) : '';
  ui.error.hidden = !code;
}
`
