import { panelModelSource } from './panel-model'
import { panelViewSource } from './panel-view'
import { panelWireSource } from './panel-wire'

// The room CSP allows this script by hash; scripts/comments-panel.test.ts checks the digest.
export const commentsPanelScriptSource = "'sha256-EmyvGY1FR4q4qB18ZYITRZKjHbT6CiSH9bvYC4TNE+M='"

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
const targetControl = ui.composer.elements['forge-comment-target'];
const scopeControl = ui.composer.elements['forge-comment-scope'];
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
  root.querySelector('[data-filter="where"]').hidden = !slides;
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
  ui.empty.hidden = view.listed.length > 0 || view.orphaned.length > 0;
  ui.orphanSection.hidden = view.orphaned.length === 0;
  for (const [name, count] of [['here', view.here], ['all', view.all], ['open', view.counts.open],
    ['resolved', view.counts.resolved], ['orphaned', view.orphaned.length]])
    root.querySelector('[data-count="' + name + '"]').textContent = String(count);
  for (const node of document.querySelectorAll('[data-count="comments-total"]')) node.textContent = String(view.all);
}
function syncComposer() {
  if (state.busy) return;
  const slides = Boolean(state.doc && state.doc.slides.length);
  const selection = targetControl.querySelector('option[value="selection"]');
  const slide = targetControl.querySelector('option[value="slide"]');
  selection.disabled = selection.hidden = !slides || !state.selection;
  slide.disabled = slide.hidden = !slides || !state.current;
  slide.textContent = state.current ? fill(labels.slide, { n: state.current.index }) : '';
  if (targetControl.selectedOptions[0].disabled)
    targetControl.value = !selection.disabled ? 'selection' : !slide.disabled ? 'slide' : 'artefact';
  ui.quote.textContent = state.selection ? state.selection.exact : '';
  ui.quote.hidden = targetControl.value !== 'selection';
  const internal = Boolean(state.viewer && state.viewer.affiliation === 'internal');
  scopeControl.querySelector('option[value="internal"]').hidden = !internal;
  targetControl.disabled = false;
  scopeControl.disabled = !internal;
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
  if (page.viewer && (!state.viewer || state.viewer.id !== page.viewer.id
    || state.viewer.affiliation !== page.viewer.affiliation)) {
    scopeControl.value = page.viewer.affiliation === 'internal' ? 'internal' : 'shared';
  }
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
  targetControl.disabled = true;
  scopeControl.disabled = true;
  ui.composer.elements.body.readOnly = true;
  ui.composer.querySelector('button[type="submit"]').disabled = true;
  showError('');
  try {
    await call('POST', input);
    if (form === ui.composer) {
      form.elements.body.value = '';
      scopeControl.value = state.viewer.affiliation === 'internal' ? 'internal' : 'shared';
    } else if (form) closeForm(form);
    await refresh();
  } catch (error) {
    showError(error.code || 'unavailable');
  } finally {
    state.busy = false;
    targetControl.disabled = false;
    ui.composer.elements.body.readOnly = false;
    syncComposer();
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
    const declared = state.doc.slides.find((slide) => slide.index === m.index);
    state.current = declared ? { index: declared.index, ...(declared.key === undefined ? {} : { key: declared.key }) } : null;
  } else if (m.type === 'selection' && state.doc) {
    state.selection = state.doc.slides.length ? selectionInput(m.target) : null;
    if (state.selection && !state.busy) targetControl.value = 'selection';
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
  else if (event.target === targetControl) syncComposer();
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
  if (state.busy || !state.viewer) return;
  const form = event.target;
  const body = form.elements.body.value;
  if (form === ui.composer) {
    const input = { action: 'add', body };
    const target = targetControl.value;
    if (target === 'selection' && state.selection) input.target = state.selection;
    else if (target === 'slide' && state.doc && state.current) input.target = slideTarget(state.doc, state.current);
    input.scope = scopeControl.value;
    act(input, form);
  } else act({ action: form.dataset.form, id: form.dataset.id, body }, form);
});
ui.status.textContent = labels.loading;
refresh().then(() => { ui.status.textContent = ''; }, (error) => {
  ui.status.textContent = '';
  showError(error.code || 'unavailable');
});
})();`
