import { presenterLinkSource } from './presenter-link'
import { readyWire, slideWire } from './wire'

export const presenterScriptSource = "'sha256-3xX24CrIBgaPWX5CD3B0qW7H5pomE4QIGgxb7Otp+DU='"

// The console (§11). The next frame gets a preview token with its goto. Notes come from
// the manage endpoint for the revision on display and stay in this document.
export const presenterScript = `(() => {
${readyWire}
${slideWire}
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
  model: null, nextReady: false, index: 0, key: undefined, shown: 0, nextShown: 0, preview: 0, audience: 0, reloaded: 0,
  viewport: { width: 1280, height: 720 }, settle: 0, held: null, hold: 0, started: 0, notes: new Map(),
};
const fill = (template, values) => template.replace(/\\{(\\w+)\\}/g, (_, name) => String(values[name]));
const items = () => (state.model ? (state.model.slides.length ? state.model.slides : state.model.anchors) : []);
const drivable = () => Boolean(state.model) && (state.model.slides.length ? state.model.drivable : state.model.anchors.length > 0);
const command = (frame, index) => {
  const item = items()[index - 1];
  if (!item || !frame.contentWindow) return;
  const message = state.model.slides.length ? { forge: 1, type: 'goto', index } : { forge: 1, type: 'goto', anchor: item.id };
  if (frame === next && state.model.slides.length) message.preview = ++state.preview;
  frame.contentWindow.postMessage(message, readOrigin);
};
const place = () => {
  if (!state.model) return;
  if (drivable() && state.index && state.shown !== state.index) {
    command(current, state.index);
    state.shown = state.index;
  }
  const following = drivable() && state.index > 0 && state.index < items().length;
  view['next-box'].hidden = !following;
  if (!following) state.nextShown = 0;
  if (following && state.nextShown !== state.index + 1) {
    next.style.opacity = state.model.slides.length ? '0' : '';
    if (state.nextReady) {
      command(next, state.index + 1);
      state.nextShown = state.index + 1;
    }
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
const displayed = () => (link.linked() && state.audience ? state.audience : state.model ? state.model.revision : 0);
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
  const item = list[state.index - 1];
  view.position.textContent = item
    ? fill(state.model.slides.length ? text.slide : text.section, { index: state.index, total: list.length }) + (item.title ? ' · ' + item.title : '')
    : text.unknown;
  view.hint.hidden = !state.model || drivable();
  const revision = displayed();
  let warning = '';
  if (state.model && revision !== state.model.revision)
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
  } else if (view['slide-notes'] && notes === null) {
    // Never leave another revision's notes on screen while this one loads.
    view['slide-notes'].textContent = text.loading;
    view['global-notes'].textContent = '';
  }
  view.warning.textContent = warning;
  view.warning.hidden = !warning;
};
const move = (index, key, timed) => {
  if (index === state.index && key === state.key) return;
  if (timed && !state.started) state.started = Date.now();
  state.index = index;
  state.key = key;
  place();
  render();
};
const goto = (index) => {
  link.post({ type: 'goto', index });
  state.settle = Date.now() + 500;
};
const navigate = (target) => {
  const list = items();
  if (!list.length || !drivable()) return;
  const index = Math.min(Math.max(target, 1), list.length);
  if (index === state.index) return;
  if (link.linked()) goto(index);
  move(index, list[index - 1].key, true);
};
const apply = (m) => {
  if (m.viewport.width !== state.viewport.width || m.viewport.height !== state.viewport.height) {
    state.viewport = m.viewport;
    resize();
  }
  state.audience = m.revision;
  if (state.model && state.model.revision < m.revision && state.reloaded !== m.revision) {
    state.reloaded = m.revision;
    state.nextReady = false;
    state.nextShown = 0;
    if (state.model.slides.length) next.style.opacity = '0';
    for (const frame of [current, next]) frame.src = frame.src;
  }
  if (m.index) move(m.index, m.key, state.index !== 0);
  else render();
};
const release = () => {
  const wait = state.settle - Date.now();
  state.hold = wait > 0 ? setTimeout(release, wait) : 0;
  if (state.hold || !state.held) return;
  const m = state.held;
  state.held = null;
  apply(m);
};
const position = (m) =>
  m.type === 'position' && Number.isSafeInteger(m.index) && m.index >= 0 && m.index <= 1000
  && (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100))
  && Number.isSafeInteger(m.revision) && m.revision > 0 && m.viewport !== null && typeof m.viewport === 'object'
  && [m.viewport.width, m.viewport.height].every((size) => Number.isSafeInteger(size) && size > 0 && size <= 10000);
// An audience window reports index 0 when its document has just loaded: it catches up. Keys pressed
// in the audience window navigate as if pressed here.
const link = presenterLink(id, 'console', (linkState) => {
  view.link.textContent = text[linkState];
  view.link.dataset.state = linkState;
  render();
}, (m) => {
  if (m.type === 'key' && steps.has(m.key)) return press(m.key);
  if (!position(m)) return;
  const copy = { index: m.index, key: m.key, revision: m.revision, viewport: { width: m.viewport.width, height: m.viewport.height } };
  if (!copy.index && state.index && drivable()) goto(state.index);
  if (Date.now() >= state.settle) apply(copy);
  else {
    state.held = copy;
    if (!state.hold) release();
  }
});
addEventListener('message', (event) => {
  if (ready(event, readOrigin, current.contentWindow)) {
    const m = event.data;
    state.model = { revision: m.revision, slides: m.slides, anchors: m.anchors, drivable: m.drivable, keyed: m.keyed };
    state.shown = 0;
    if (!link.linked()) {
      state.index = m.slides.length || !m.anchors.length ? 0 : 1;
      state.key = undefined;
      state.shown = state.index;
    }
    place();
    render();
  } else if (ready(event, readOrigin, next.contentWindow)) {
    state.nextReady = true;
    state.nextShown = 0;
    place();
  } else if (event.source === next.contentWindow && event.origin === readOrigin &&
      event.data?.forge === 1 && event.data.type === 'preview' && event.data.token === state.preview &&
      state.nextReady && state.nextShown === state.index + 1 && !view['next-box'].hidden) {
    next.style.opacity = '';
  } else if (slide(event, readOrigin, current.contentWindow)) {
    state.shown = event.data.index;
    if (!link.linked()) move(event.data.index, event.data.key, state.index !== 0);
    else place();
  }
});
const steps = new Map([['ArrowRight', 1], ['ArrowDown', 1], ['PageDown', 1], [' ', 1], ['ArrowLeft', -1], ['ArrowUp', -1], ['PageUp', -1], ['Home', 0], ['End', 0]]);
const press = (key) => navigate(key === 'Home' ? 1 : key === 'End' ? items().length : state.index + steps.get(key));
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || !steps.has(event.key)) return;
  event.preventDefault();
  press(event.key);
});
document.getElementById('forge-presenter-previous').addEventListener('click', () => navigate(state.index - 1));
document.getElementById('forge-presenter-next-slide').addEventListener('click', () => navigate(state.index + 1));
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
