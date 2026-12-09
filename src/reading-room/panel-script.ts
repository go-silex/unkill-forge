import { panelModelSource } from './panel-model'
import { panelViewSource } from './panel-view'
import { panelWireSource } from './panel-wire'

// The room CSP allows this script by hash; scripts/comments-panel.test.ts checks the digest.
export const commentsPanelScriptSource = "'sha256-XzLXzI7JDa7zHGiq5dr8X4ql0P2pjVDLRhpKMhMKWSI='"

export const commentsPanelScript = `(() => {
const root = document.getElementById('forge-comments-panel');
const frame = document.getElementById('forge-room-guest');
if (!root || !frame) return;
const labels = JSON.parse(root.dataset.labels);
const readOrigin = new URL(frame.src).origin;
const ui = {
  list: root.querySelector('.forge-comments__threads'),
  empty: root.querySelector('.forge-comments__empty'),
  orphanSection: root.querySelector('.forge-comments__orphans'),
  orphans: root.querySelector('.forge-comments__orphans ol'),
  error: root.querySelector('.forge-comments__error'),
  status: root.querySelector('.forge-comments__status'),
  composer: root.querySelector('.forge-comments__composer'),
  quote: root.querySelector('[data-selection]'),
};
const state = {
  viewer: null, threads: [], comments: new Map(), nodes: new Map(), missing: new Set(), results: new Map(),
  handles: new Map(), byHandle: new Map(), next: 1, doc: null, current: null, selection: null, busy: false,
};
${panelWireSource}
${panelModelSource}
${panelViewSource}
const post = (message) => frame.contentWindow.postMessage(Object.assign({ forge: 1 }, message), readOrigin);
const checked = (name) => root.querySelector('input[name="' + name + '"]:checked').value;
const option = (name, value) => root.querySelector('input[name="' + name + '"][value="' + value + '"]');
// Handles are per page load and never comment IDs; the guest only learns targets (§13).
function handleOf(id) {
  let handle = state.handles.get(id);
  if (!handle) {
    handle = 'h' + state.next++;
    state.handles.set(id, handle);
    state.byHandle.set(handle, id);
  }
  return handle;
}
function highlight() {
  if (!state.doc) return;
  const anchors = state.threads.filter((thread) => !wholeArtefact(thread.target))
    .map((thread) => ({ handle: handleOf(thread.id), target: thread.target }));
  for (let at = 0; at < anchors.length; at += 2000) post({ type: 'highlight', anchors: anchors.slice(at, at + 2000) });
}
function render() {
  const slides = Boolean(state.doc && state.doc.slides.length);
  option('forge-comments-where', 'slide').disabled = !slides;
  if (!slides) option('forge-comments-where', 'all').checked = true;
  const places = new Map(state.threads.map((thread) =>
    [thread.id, placementOf(thread, state.results.get(thread.id), state.missing)]));
  const filter = { where: checked('forge-comments-where'), status: checked('forge-comments-status') };
  const view = arrange(state.threads, places, filter, state.current);
  const nodeOf = (thread) => {
    const node = state.nodes.get(thread.id).node;
    placeThread(node, places.get(thread.id));
    return node;
  };
  show(ui.list, view.listed.map(nodeOf));
  show(ui.orphans, view.orphaned.map(nodeOf));
  ui.empty.hidden = view.listed.length > 0;
  ui.orphanSection.hidden = view.orphaned.length === 0;
  for (const [name, count] of [['here', view.here], ['all', view.all], ['orphaned', view.orphaned.length]])
    root.querySelector('[data-count="' + name + '"]').textContent = String(count);
}
function syncComposer() {
  option('forge-comment-target', 'selection').disabled = !state.selection;
  option('forge-comment-target', 'slide').disabled = !(state.doc && state.current);
  ui.quote.textContent = state.selection ? state.selection.exact : '';
  ui.quote.hidden = !state.selection;
  const chosen = ui.composer.querySelector('input[name="forge-comment-target"]:checked');
  if (!chosen || chosen.disabled)
    option('forge-comment-target', state.selection ? 'selection' : state.doc && state.current ? 'slide' : 'artefact').checked = true;
  const internal = Boolean(state.viewer && state.viewer.affiliation === 'internal');
  ui.composer.querySelector('[data-scope]').hidden = !internal;
  ui.composer.querySelector('[data-shared]').hidden = !state.viewer || internal;
  ui.composer.querySelector('button[type="submit"]').disabled = !state.viewer;
}
function adopt() {
  const nodes = new Map();
  state.comments = new Map();
  for (const thread of state.threads) {
    const signature = JSON.stringify([state.viewer, thread]);
    const cached = state.nodes.get(thread.id);
    nodes.set(thread.id, cached && cached.signature === signature ? cached : { signature, node: threadNode(thread) });
    for (const comment of [thread, ...thread.replies]) if (!comment.deleted) state.comments.set(comment.id, comment);
  }
  state.nodes = nodes;
}
async function call(method, body, query) {
  const init = { method, credentials: 'same-origin', redirect: 'manual', headers: { Accept: 'application/json' } };
  if (body) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const failure = (code) => Object.assign(new Error(code), { code });
  let response;
  try {
    response = await fetch(root.dataset.endpoint + (query || ''), init);
  } catch {
    throw failure('unavailable');
  }
  if (response.type === 'opaqueredirect' || response.status === 401) throw failure('session');
  const data = await response.json().catch(() => null);
  if (!response.ok || !isRecord(data)) throw failure(isRecord(data) && typeof data.error === 'string' ? data.error : 'unavailable');
  return data;
}
async function refresh() {
  const threads = [];
  const missing = new Set();
  let page = null;
  let query = '';
  do {
    page = await call('GET', null, query);
    threads.push(...page.threads);
    for (const path of page.missingPaths) missing.add(path);
    query = typeof page.nextCursor === 'string' ? '?cursor=' + encodeURIComponent(page.nextCursor) : '';
  } while (query);
  const kept = new Set(threads.map((thread) => thread.id));
  const gone = state.threads.filter((thread) => !kept.has(thread.id) && state.handles.has(thread.id));
  if (gone.length && state.doc) post({ type: 'clear', handles: gone.map((thread) => state.handles.get(thread.id)) });
  state.viewer = page.viewer;
  state.missing = missing;
  state.threads = threads;
  adopt();
  highlight();
  render();
  syncComposer();
}
async function act(input, form) {
  if (state.busy) return;
  state.busy = true;
  root.setAttribute('aria-busy', 'true');
  showError('');
  try {
    await call('POST', input);
    if (form === ui.composer) form.elements.body.value = '';
    else if (form) closeForm(form);
    await refresh();
  } catch (error) {
    showError(error.code || 'unavailable');
  } finally {
    state.busy = false;
    root.removeAttribute('aria-busy');
  }
}
function select(id) {
  const thread = state.threads.find((item) => item.id === id);
  const result = state.results.get(id);
  if (!thread || !state.doc || !result || result.state !== 'anchored') return;
  if (result.index) post({ type: 'goto', index: result.index });
  const handle = handleOf(id);
  post({ type: 'highlight', anchors: [{ handle, target: thread.target }], focus: handle });
}
window.addEventListener('message', (event) => {
  if (!fromGuest(event, readOrigin, frame.contentWindow)) return;
  const m = event.data;
  if (m.type === 'ready' && ready(event, readOrigin, frame.contentWindow)) {
    state.doc = { path: m.path, slides: m.slides };
    state.current = null;
    state.selection = null;
    state.results.clear();
    highlight();
  } else if (m.type === 'slide' && state.doc && slideMessage(m)) {
    state.current = m.key === undefined ? { index: m.index } : { index: m.index, key: m.key };
  } else if (m.type === 'selection' && state.doc) {
    state.selection = selectionInput(m.target);
    if (state.selection) option('forge-comment-target', 'selection').checked = true;
  } else if (m.type === 'anchored' && anchoredResults(m)) {
    for (const item of m.results) {
      const id = state.byHandle.get(item.handle);
      if (id) state.results.set(id, item);
    }
  } else return;
  render();
  syncComposer();
});
root.addEventListener('change', (event) => {
  if (/^forge-comments-(where|status)$/.test(event.target.name)) render();
});
root.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const { action, id, thread } = button.dataset;
  if (action === 'show') select(thread);
  else if (action === 'edit') openEdit(id);
  else if (action === 'cancel') closeForm(button.closest('form'));
  else if (action === 'status') act({ action: 'status', id, status: button.dataset.status });
  else if (action === 'reply') {
    const form = root.querySelector('li[data-thread="' + CSS.escape(thread) + '"] > form[data-form="reply"]');
    form.hidden = false;
    form.elements.body.focus();
  } else if (action === 'delete' && button.dataset.confirm) act({ action: 'delete', id });
  else if (action === 'delete') {
    button.dataset.confirm = '1';
    button.textContent = labels.confirmDelete;
  }
});
root.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const body = form.elements.body.value;
  if (form === ui.composer) {
    const input = { action: 'add', body };
    const target = checked('forge-comment-target');
    if (target === 'selection' && state.selection) input.target = state.selection;
    else if (target === 'slide' && state.doc && state.current) input.target = slideTarget(state.doc, state.current);
    if (state.viewer && state.viewer.affiliation === 'internal') input.scope = checked('forge-comment-scope');
    act(input, form);
  } else act({ action: form.dataset.form, id: form.dataset.id, body }, form);
});
ui.status.textContent = labels.loading;
refresh().then(() => { ui.status.textContent = ''; }, (error) => {
  ui.status.textContent = '';
  showError(error.code || 'unavailable');
});
})();`
