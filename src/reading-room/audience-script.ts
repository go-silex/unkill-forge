import { presenterLinkSource } from './presenter-link'
import { liveReadyWire, liveWire, readyWire, slideWire } from './wire'

export const audienceScriptSource = "'sha256-rfzDeqJrUc59XaVMRD/EGK5dYgLm6pJYA59D4+bHBRY='"

// The audience window (§11) is the source of truth: it applies `goto` to its guest and reports the
// position the guest shows. It never loads notes or comments. Index 0 means its document has just
// loaded or its position is unknown. Navigation keys pressed here go to the console, which decides.
export const audienceScript = `(() => {
${readyWire}
${liveReadyWire}
${slideWire}
${liveWire}
${presenterLinkSource}
window.opener = null;
const frame = document.getElementById('forge-room-guest');
const status = document.getElementById('forge-audience-link');
const readOrigin = new URL(frame.src).origin;
const state = { model: null, index: 0, key: undefined, pending: 0, request: 0, reported: 0 };
let link = null;
const announce = () => {
  if (!link || !link.linked() || !state.model?.document || state.model.invalidated) return;
  const { path, revision, slides, anchors, drivable, keyed, document } = state.model;
  link.post({ type: 'inventory', path, revision, slides, anchors, drivable, keyed, document, liveReady: true });
};
const report = () => {
  if (!link || !link.linked() || !state.model) return;
  const message = { type: 'position', index: state.index, revision: state.model.revision, viewport: { width: innerWidth, height: innerHeight } };
  if (state.model.liveReady !== undefined) message.liveReady = state.model.liveReady;
  if (state.model.document) Object.assign(message, { document: state.model.document, request: state.reported });
  if (state.model.invalidated) message.invalidated = true;
  if (state.key !== undefined) message.key = state.key;
  link.post(message);
};
const go = (index, document, revision, request, scoped) => {
  const model = state.model;
  if (scoped && (!model?.document || model.invalidated)) return;
  if (!model) {
    state.pending = index;
    return;
  }
  if (model.document && !model.invalidated) {
    if (!scoped) return;
    if (document !== model.document || revision !== model.revision || !Number.isSafeInteger(request) || request <= state.request) return;
    state.request = request;
    frame.contentWindow.postMessage({ forge: 1, type: 'goto', index, document, revision, request }, readOrigin);
    return;
  }
  if (scoped) return;
  if (model.liveReady !== undefined) return;
  if (model.slides.length) {
    if (model.drivable && index <= model.slides.length) frame.contentWindow.postMessage({ forge: 1, type: 'goto', index }, readOrigin);
    return;
  }
  const anchor = model.anchors[index - 1];
  if (!anchor) return;
  frame.contentWindow.postMessage({ forge: 1, type: 'goto', anchor: anchor.id }, readOrigin);
  state.index = index;
  report();
};
addEventListener('message', (event) => {
  if (liveReady(event, readOrigin, frame.contentWindow)) {
    const m = event.data;
    state.model = { path: m.path, revision: m.revision, slides: m.slides, anchors: m.anchors, drivable: m.drivable, keyed: m.keyed, document: m.document, liveReady: m.liveReady };
    state.index = 0;
    state.key = undefined;
    state.request = 0;
    state.reported = 0;
    announce();
    report();
    if (state.pending) go(state.pending);
    state.pending = 0;
  } else if (livePosition(event, readOrigin, frame.contentWindow, state.model)) {
    const m = event.data;
    if (m.request && m.request !== state.request) return;
    state.index = m.index;
    state.key = m.key;
    state.reported = m.request;
    if (!m.index) state.model.invalidated = true;
    report();
  } else if (state.model?.liveReady === undefined && slide(event, readOrigin, frame.contentWindow)) {
    state.index = event.data.index;
    state.key = event.data.key;
    report();
  }
});
const show = (linkState) => {
  status.hidden = linkState !== 'lost';
  if (linkState === 'linked') { announce(); report(); }
};
const id = location.hash.slice(1);
if (/^[0-9a-f]{32}$/.test(id))
  link = presenterLink(id, 'audience', show, (m) => {
    if (m.type === 'goto' && Number.isSafeInteger(m.index) && m.index > 0 && m.index <= 1000)
      go(m.index, m.document, m.revision, m.request, 'document' in m || 'revision' in m || 'request' in m);
  });
else show('lost');
// A new console reuses this window by name and changes only the fragment: reload to join its channel.
addEventListener('hashchange', () => location.reload());
addEventListener('resize', report);
const keys = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Home', 'End'];
document.addEventListener('keydown', (event) => {
  if (!link || !link.linked() || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || !keys.includes(event.key)) return;
  event.preventDefault();
  link.post({ type: 'key', key: event.key });
});
})();`
