import { presenterLinkSource } from './presenter-link'
import { liveWire, readyWire } from './wire'

export const presenterScriptSource = "'sha256-Vcdxj+zhXICLjRrVHGkosWmfTJjukEfz/Yv/QsvsdTA='"

// The console (§11). Its frames receive only `goto`; notes come from the manage endpoint for the
// revision on display and stay in this document.
export const presenterScript = `(() => {
${readyWire}
${liveWire}
${presenterLinkSource}
const root = document.getElementById('forge-presenter');
const text = root.dataset;
const current = document.getElementById('forge-room-guest');
const next = document.getElementById('forge-presenter-next');
const readOrigin = new URL(current.src).origin;
const view = {};
for (const name of ['position', 'hint', 'clock', 'timer', 'link', 'warning', 'next-box', 'slide-notes', 'global-notes'])
  view[name] = document.getElementById('forge-presenter-' + name);
const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const state = {
  model: null, document: '', nextReady: false, index: 0, key: undefined, desired: 0, nextShown: 0, reloaded: 0,
  local: null, audience: null, retired: new Set(), localRetired: new Set(), request: 0, localPending: 0, localTarget: 0, audiencePending: 0,
  viewport: { width: 1280, height: 720 }, started: 0, notes: new Map(),
};
const fill = (template, values) => template.replace(/\\{(\\w+)\\}/g, (_, name) => String(values[name]));
const items = () => (state.model ? (state.model.slides.length ? state.model.slides : state.model.anchors) : []);
const drivable = () => Boolean(state.model) && (state.model.slides.length ? state.model.drivable : state.model.anchors.length > 0);
const command = (frame, index) => {
  const item = items()[index - 1];
  if (!item || !frame.contentWindow) return;
  const message = state.model.slides.length ? { forge: 1, type: 'goto', index } : { forge: 1, type: 'goto', anchor: item.id };
  frame.contentWindow.postMessage(message, readOrigin);
};
const sendLocal = (index, request) => {
  if (!state.document || !state.model || !drivable()) return;
  if (!state.model.slides.length) {
    command(current, index);
    state.local = { index, key: undefined, document: state.document, revision: state.model.revision };
    if (!link.linked()) select(state.local);
    return;
  }
  state.localPending = request;
  state.localTarget = index;
  current.contentWindow.postMessage({ forge: 1, type: 'goto', index, document: state.document, revision: state.model.revision, request }, readOrigin);
};
const sendAudience = (index, request) => {
  if (!link.linked() || !state.audience || !state.model || state.audience.revision !== state.model.revision) return;
  state.audiencePending = request;
  link.post({ type: 'goto', index, request, document: state.audience.document, revision: state.audience.revision });
};
const place = () => {
  if (!state.model) return;
  const following = drivable() && state.index > 0 && state.index < items().length;
  view['next-box'].hidden = !following;
  if (following && state.nextReady && state.nextShown !== state.index + 1) {
    command(next, state.index + 1);
    state.nextShown = state.index + 1;
  }
};
const resize = () => {
  const { width, height } = state.viewport;
  for (const frame of [current, next]) {
    frame.parentElement.style.aspectRatio = width + ' / ' + height;
    frame.style.width = width + 'px';
    frame.style.height = height + 'px';
  }
  fit();
};
const fit = () => {
  for (const frame of [current, next]) frame.style.transform = 'scale(' + frame.parentElement.clientWidth / state.viewport.width + ')';
};
// Notes follow the audience window's revision, or this console's frame without one.
const displayed = () => (link.linked() ? state.audience?.revision : state.local?.revision) || 0;
const loadNotes = (revision) => {
  if (!text.notes || !revision || state.notes.has(revision)) return;
  state.notes.set(revision, null);
  fetch(text.notes + '?revision=' + revision, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((notes) => {
      state.notes.set(revision, notes);
      render();
    })
    .catch(() => {
      state.notes.delete(revision);
      if (!view['slide-notes'] || revision !== displayed()) return;
      view['slide-notes'].textContent = text.unavailable;
      view['global-notes'].textContent = '';
    });
};
const showNotes = (box, html, empty) => {
  if (html) box.innerHTML = html;
  else box.textContent = empty;
};
const render = () => {
  const list = items();
  const item = state.model && displayed() === state.model.revision ? list[state.index - 1] : null;
  view.position.textContent = item
    ? fill(state.model.slides.length ? text.slide : text.section, { index: state.index, total: list.length }) + (item.title ? ' · ' + item.title : '')
    : text.unknown;
  view.hint.hidden = !state.model || drivable();
  const revision = displayed();
  let warning = '';
  if (state.model && revision && revision !== state.model.revision)
    warning = fill(text.revisionMismatch, { preview: state.model.revision, audience: revision });
  loadNotes(revision);
  const notes = state.notes.get(revision);
  if (notes && view['slide-notes']) {
    const note = state.index ? notes.slides.find((entry) => entry.key === (state.key === undefined ? state.index : state.key)) : null;
    showNotes(view['slide-notes'], note && note.html, text.noSlideNotes);
    showNotes(view['global-notes'], notes.global, text.noGlobalNotes);
    const keys = new Set(list.map((entry, index) => (state.model.keyed ? entry.key : index + 1)));
    if (!warning && state.model && notes.slides.length && (notes.slides.length !== list.length || notes.slides.some((entry) => !keys.has(entry.key))))
      warning = fill(text.mismatch, { slides: list.length, notes: notes.slides.length });
  } else if (view['slide-notes']) {
    // Never leave another revision's notes on screen while this one loads.
    view['slide-notes'].textContent = revision ? text.loading : text.noSlideNotes;
    view['global-notes'].textContent = '';
  }
  view.warning.textContent = warning;
  view.warning.hidden = !warning;
};
const select = (m) => {
  const index = m?.index || 0;
  const key = index ? m.key : undefined;
  if (index && state.index && index !== state.index && !state.started) state.started = Date.now();
  state.index = index;
  state.key = key;
  place();
  render();
};
const resolveTarget = (target) => {
  const clamp = (index) => Math.min(Math.max(index, 1), items().length);
  if (typeof target === 'number') return clamp(target);
  let index = clamp(target.base);
  for (const move of target.moves)
    index = clamp(typeof move === 'number' ? move : move.end ? items().length : index + move.step);
  return index;
};
const navigate = (target) => {
  if (!items().length || !drivable()) return;
  if (state.audience && state.model.revision !== state.audience.revision) {
    if (typeof state.desired !== 'object') state.desired = { base: state.desired || state.index || 1, moves: [] };
    state.desired.moves.push(target);
    return;
  }
  const index = resolveTarget(typeof target === 'object' ? { base: state.desired || state.index || 1, moves: [target] } : target);
  if (index === state.desired) return;
  state.desired = index;
  const request = ++state.request;
  sendLocal(index, request);
  sendAudience(index, request);
};
const step = (amount) => {
  if (state.audience && state.model?.revision !== state.audience.revision) return navigate({ step: amount });
  navigate(Math.max((state.desired || state.index || 1) + amount, 1));
};
const position = (m) =>
  m.type === 'position' && Number.isSafeInteger(m.index) && m.index >= 0 && m.index <= 1000
  && (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100))
  && typeof m.document === 'string' && /^[0-9a-f]{32}$/.test(m.document)
  && Number.isSafeInteger(m.request) && m.request >= 0
  && Number.isSafeInteger(m.revision) && m.revision > 0 && m.viewport !== null && typeof m.viewport === 'object'
  && [m.viewport.width, m.viewport.height].every((size) => Number.isSafeInteger(size) && size > 0 && size <= 10000);
const link = presenterLink(id, 'console', (linkState) => {
  view.link.textContent = text[linkState];
  view.link.dataset.state = linkState;
  if (linkState !== 'linked') {
    state.audience = null;
    state.audiencePending = 0;
    const local = state.local;
    select(local && state.model && local.document === state.document && local.revision === state.model.revision ? local : null);
    state.desired = state.localPending ? state.localTarget : state.index;
  } else select(state.audience);
}, (m) => {
  if (m.type === 'key' && steps.has(m.key)) return press(m.key);
  if (!position(m) || state.retired.has(m.document)) return;
  const previous = state.audience;
  const fresh = !previous || previous.document !== m.document;
  if (fresh) {
    if (m.request || (previous && m.revision < previous.revision)) return;
    if (previous) state.retired.add(previous.document);
    state.audiencePending = 0;
  } else {
    if (m.revision !== previous.revision) return;
    if (m.index && m.request && m.request !== state.audiencePending) return;
    if (!m.request && state.audiencePending && m.index) return;
  }
  if (!m.index || m.request) state.audiencePending = 0;
  state.audience = { index: m.index, key: m.key, revision: m.revision, document: m.document };
  if (m.viewport.width !== state.viewport.width || m.viewport.height !== state.viewport.height) {
    state.viewport = m.viewport;
    resize();
  }
  if (state.model && state.model.revision < m.revision && state.reloaded !== m.revision) {
    state.reloaded = m.revision;
    if (state.document) state.localRetired.add(state.document);
    state.document = '';
    state.local = null;
    state.localPending = 0;
    state.nextReady = false;
    current.src = current.src;
    next.src = next.src;
  }
  select(state.audience);
  if (state.model?.revision === m.revision) {
    if (fresh && state.desired && drivable()) sendAudience(state.desired, ++state.request);
    else if (m.index && !state.audiencePending) state.desired = m.index;
  }
  const item = items()[m.index - 1];
  if (!m.request && m.index && (!previous || previous.index !== m.index || previous.key !== m.key)
    && !state.audiencePending && state.model && state.model.revision === m.revision && item
    && (m.key === undefined || item.key === m.key)
    && (state.localPending ? state.localTarget !== m.index : !state.local || state.local.index !== m.index
      || state.local.document !== state.document || state.local.revision !== m.revision))
    sendLocal(m.index, ++state.request);
});
addEventListener('message', (event) => {
  if (liveReady(event, readOrigin, current.contentWindow)) {
    const m = event.data;
    if (state.localRetired.has(m.document) || state.document === m.document) return;
    if (state.document) state.localRetired.add(state.document);
    state.model = { revision: m.revision, slides: m.slides, anchors: m.anchors, drivable: m.drivable, keyed: m.keyed };
    state.document = m.document;
    state.local = null;
    state.localPending = 0;
    if (!link.linked()) select(null);
    const matchingAudience = state.audience?.revision === m.revision ? state.audience : null;
    const wanted = state.desired || matchingAudience?.index;
    if (wanted && drivable()) {
      state.desired = resolveTarget(wanted);
      const request = ++state.request;
      sendLocal(state.desired, request);
      if (matchingAudience && matchingAudience.index !== state.desired && !state.audiencePending) sendAudience(state.desired, request);
    } else if (!m.slides.length && m.anchors.length) {
      state.local = { index: 1, revision: m.revision, document: m.document };
      if (!link.linked()) { state.desired = 1; select(state.local); }
    }
    place();
    render();
  } else if (ready(event, readOrigin, next.contentWindow)) {
    state.nextReady = true;
    state.nextShown = 0;
    place();
  } else if (livePosition(event, readOrigin, current.contentWindow)) {
    const m = event.data;
    if (!state.model || state.localRetired.has(m.document) || m.document !== state.document || m.revision !== state.model.revision) return;
    if (m.index && m.request && m.request !== state.localPending) return;
    if (!m.request && state.localPending && m.index) return;
    if (!m.index || m.request) state.localPending = 0;
    if (!m.index) state.localRetired.add(m.document);
    state.local = { index: m.index, key: m.key, document: m.document, revision: m.revision };
    if (!link.linked()) {
      select(state.local);
      if (m.index && !state.localPending) state.desired = m.index;
    }
  }
});
const steps = new Map([['ArrowRight', 1], ['ArrowDown', 1], ['PageDown', 1], [' ', 1], ['ArrowLeft', -1], ['ArrowUp', -1], ['PageUp', -1], ['Home', 0], ['End', 0]]);
const press = (key) => key === 'Home' ? navigate(1) : key === 'End' ? navigate({ end: true }) : step(steps.get(key));
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || !steps.has(event.key)) return;
  event.preventDefault();
  press(event.key);
});
document.getElementById('forge-presenter-previous').addEventListener('click', () => step(-1));
document.getElementById('forge-presenter-next-slide').addEventListener('click', () => step(1));
document.getElementById('forge-presenter-reset').addEventListener('click', () => {
  state.started = 0;
  view.timer.textContent = '0:00';
});
// The audience window drops its opener, so some browsers cannot find it again by name: keep the
// reference and bring that window back instead of opening a second one.
let audience = null;
document.getElementById('forge-presenter-open').addEventListener('click', () => {
  if (audience && !audience.closed) audience.focus();
  else audience = window.open(text.audience + '#' + id, text.window, 'popup,width=1280,height=720');
});
const two = (value) => String(value).padStart(2, '0');
const tick = () => {
  view.clock.textContent = new Date().toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' });
  const seconds = state.started ? Math.floor((Date.now() - state.started) / 1000) : 0;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  view.timer.textContent = (hours ? hours + ':' + two(minutes) : minutes) + ':' + two(seconds % 60);
};
tick();
setInterval(tick, 500);
resize();
new ResizeObserver(fit).observe(current.parentElement);
new ResizeObserver(fit).observe(next.parentElement);
render();
})();`
