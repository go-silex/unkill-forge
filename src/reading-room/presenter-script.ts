import { presenterLinkSource } from './presenter-link'
import { presenterNotesSource } from './presenter-notes-script'
import { presenterPreviewSource } from './presenter-preview'
import { readyWire, slideWire } from './wire'

export const presenterScriptSource = "'sha256-KtfEn4sVPNVbybW2wvVMKqygHO+bwkxL22SpSeeiafo='"

// The console (§11). The next slide frame receives a revision-bound preview request;
// notes come from the manage endpoint and stay in this document.
export const presenterScript = `(() => {
${readyWire}
${slideWire}
${presenterLinkSource}
${presenterPreviewSource}
${presenterNotesSource}
const root = document.getElementById('forge-presenter');
const text = root.dataset;
const current = document.getElementById('forge-room-guest');
const next = document.getElementById('forge-presenter-next');
const readOrigin = new URL(current.src).origin;
const view = {};
for (const name of ['position', 'hint', 'clock', 'timer', 'link', 'warning', 'next-box', 'preview-unavailable', 'slide-notes', 'global-notes'])
  view[name] = document.getElementById('forge-presenter-' + name);
const preview = presenterPreview(next, view['preview-unavailable'], readOrigin);
const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const state = {
  model: null, nextReady: null, local: null, index: 0, key: undefined, routeOnly: false, awaiting: 0, generation: 0, attestedRevision: 0, shown: 0, nextShown: 0, audience: 0, minRevision: 0, reloadCurrent: 0, reloadNext: 0,
  viewport: { width: 1280, height: 720 }, settle: 0, held: null, hold: 0, started: 0, notes: new Map(),
};
const fill = (template, values) => template.replace(/\\{(\\w+)\\}/g, (_, name) => String(values[name]));
const items = () => (state.model ? (state.model.slides.length ? state.model.slides : state.model.anchors) : []);
const drivable = () => Boolean(state.model) && (state.model.slides.length ? state.model.drivable : state.model.anchors.length > 0);
const invalidate = () => {
  state.nextShown = 0;
  preview.reset();
};
const reload = (frame, revision) => {
  const field = frame === current ? 'reloadCurrent' : 'reloadNext';
  if (state[field] === revision) return;
  state[field] = revision;
  frame.src = frame.src;
};
const advance = (revision, source) => {
  if (revision <= state.minRevision) return;
  const transitioning = state.minRevision > 0;
  state.minRevision = revision;
  invalidate();
  if (transitioning) {
    state.routeOnly = Boolean(state.model && state.model.slides.length);
    state.attestedRevision = 0;
    state.generation++;
    state.held = null;
  }
  if (source !== current && state.model && state.model.revision < revision) reload(current, revision);
  if (source !== next && state.nextReady && state.nextReady.revision < revision) reload(next, revision);
};
const command = (frame, index) => {
  const item = items()[index - 1];
  if (!item || !frame.contentWindow) return;
  const message = state.model.slides.length ? { forge: 1, type: 'goto', index } : { forge: 1, type: 'goto', anchor: item.id };
  if (frame === next) preview.request(message, state.model.slides.length ? state.model.revision : 0);
  else frame.contentWindow.postMessage(message, readOrigin);
};
const place = () => {
  if (!state.model) return;
  if (state.model.revision >= state.minRevision && drivable() && state.index && state.shown !== state.index) {
    command(current, state.index);
    state.shown = state.index;
  }
  const following = drivable() && state.index > 0 && state.index < items().length;
  view['next-box'].hidden = !following;
  if (!following) {
    invalidate();
    return;
  }
  if (state.nextShown === state.index + 1) return;
  invalidate();
  if (state.model.revision >= state.minRevision && state.nextReady && state.nextReady.revision === state.model.revision && state.nextReady.path === state.model.path) {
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
const move = (index, key, timed) => {
  if (index === state.index && key === state.key) return;
  invalidate();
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
  if (state.model.slides.length) {
    state.routeOnly = true;
    state.awaiting = index;
    state.attestedRevision = 0;
    state.generation++;
    state.held = null;
  }
  if (link.linked()) goto(index);
  move(index, list[index - 1].key, true);
};
const apply = (m) => {
  if (m.generation !== state.generation || m.revision < state.minRevision) return;
  if (m.viewport.width !== state.viewport.width || m.viewport.height !== state.viewport.height) {
    state.viewport = m.viewport;
    resize();
  }
  state.audience = m.revision;
  advance(m.revision, null);
  if (!m.index && state.model && state.model.slides.length) {
    state.routeOnly = true;
    state.attestedRevision = 0;
  }
  if (m.index && (!state.awaiting || m.index === state.awaiting) && m.generation === state.generation && m.revision >= state.minRevision) {
    state.awaiting = 0;
    state.routeOnly = false;
    state.attestedRevision = m.revision;
    move(m.index, m.key, state.index !== 0);
  }
  render();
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
  if (state.model && state.model.slides.length) {
    state.generation++;
    state.held = null;
    const local = linkState === 'lost' && state.local && state.local.revision === state.model.revision && state.local.revision >= state.minRevision ? state.local : null;
    state.routeOnly = !local;
    state.awaiting = 0;
    state.attestedRevision = local ? local.revision : 0;
    if (local) move(local.index, local.key, false);
  }
  render();
}, (m) => {
  if (m.type === 'key' && steps.has(m.key)) return press(m.key);
  if (!position(m)) return;
  const copy = { index: m.index, key: m.key, revision: m.revision, generation: state.generation, viewport: { width: m.viewport.width, height: m.viewport.height } };
  if (copy.revision > state.minRevision) {
    advance(copy.revision, null);
    copy.generation = state.generation;
    render();
  }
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
    if (m.revision < state.minRevision || (state.model && m.revision < state.model.revision)) {
      if (m.revision < state.minRevision) reload(current, state.minRevision);
      return;
    }
    const previous = state.model;
    advance(m.revision, current);
    invalidate();
    state.local = null;
    state.model = { path: m.path, revision: m.revision, slides: m.slides, anchors: m.anchors, drivable: m.drivable, keyed: m.keyed };
    state.shown = 0;
    if (m.slides.length && (!link.linked() || state.attestedRevision !== m.revision)) {
      state.routeOnly = true;
      state.attestedRevision = 0;
    } else if (!m.slides.length) {
      state.routeOnly = false;
      state.awaiting = 0;
    }
    if (link.linked() && state.index > (m.slides.length || m.anchors.length)) {
      state.index = m.slides.length || m.anchors.length;
      state.key = undefined;
      state.awaiting = m.slides.length ? state.index : 0;
    }
    if (!link.linked()) {
      const route = m.drivable && Number.isSafeInteger(m.route) && m.route > 0 && m.route <= m.slides.length ? m.route : 0;
      const count = m.slides.length || m.anchors.length;
      state.index = previous && state.index > 0 && state.index <= count ? state.index : route || (m.slides.length || !m.anchors.length ? 0 : 1);
      state.awaiting = m.slides.length ? state.index : 0;
      state.key = undefined;
      state.shown = previous ? 0 : state.index;
    }
    place();
    render();
  } else if (ready(event, readOrigin, next.contentWindow)) {
    if (event.data.revision < state.minRevision ||
        (state.model && event.data.revision < state.model.revision) ||
        (state.nextReady && event.data.revision < state.nextReady.revision)) {
      if (event.data.revision < state.minRevision) reload(next, state.minRevision);
      return;
    }
    advance(event.data.revision, next);
    invalidate();
    state.nextReady = { path: event.data.path, revision: event.data.revision };
    place();
    render();
  } else if (!preview.accept(event) && slide(event, readOrigin, current.contentWindow)) {
    state.shown = event.data.index;
    if (state.model && state.model.revision >= state.minRevision)
      state.local = { index: event.data.index, key: event.data.key, revision: state.model.revision };
    if (!link.linked() && state.model && state.model.revision >= state.minRevision &&
        (!state.awaiting || state.awaiting === event.data.index)) {
      state.awaiting = 0;
      state.routeOnly = false;
      state.attestedRevision = state.model.revision;
      move(event.data.index, event.data.key, state.index !== 0);
      render();
    } else if (link.linked()) place();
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
