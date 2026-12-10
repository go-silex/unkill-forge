import { presenterLinkSource } from './presenter-link'
import { liveWire, readyWire } from './wire'

export const audienceScriptSource = "'sha256-fVZU89Bml8339AaNynh9NX+Z66lZXALRC/WrqHhTC5w='"

// The audience window (§11) is the source of truth: it applies `goto` to its guest and reports the
// position the guest shows. It never loads notes or comments. Index 0 means its document has just
// loaded or its position is unknown. Navigation keys pressed here go to the console, which decides.
export const audienceScript = `(() => {
${readyWire}
${liveWire}
${presenterLinkSource}
window.opener = null;
const frame = document.getElementById('forge-room-guest');
const status = document.getElementById('forge-audience-link');
const readOrigin = new URL(frame.src).origin;
const state = { model: null, document: '', index: 0, key: undefined, retired: new Set() };
let link = null;
const report = (request = 0) => {
  if (!link || !link.linked() || !state.model) return;
  const message = { type: 'position', index: state.index, document: state.document, request, revision: state.model.revision, viewport: { width: innerWidth, height: innerHeight } };
  if (state.key !== undefined) message.key = state.key;
  link.post(message);
};
const go = (m) => {
  const model = state.model;
  if (!model || m.document !== state.document || m.revision !== model.revision) return;
  if (model.slides.length) {
    if (model.drivable && m.index <= model.slides.length)
      frame.contentWindow.postMessage({ forge: 1, type: 'goto', index: m.index, document: state.document, revision: model.revision, request: m.request }, readOrigin);
    return;
  }
  const anchor = model.anchors[m.index - 1];
  if (!anchor) return;
  frame.contentWindow.postMessage({ forge: 1, type: 'goto', anchor: anchor.id }, readOrigin);
  state.index = m.index;
  state.key = undefined;
  report(m.request);
};
addEventListener('message', (event) => {
  if (liveReady(event, readOrigin, frame.contentWindow)) {
    const m = event.data;
    if (state.retired.has(m.document) || state.document === m.document) return;
    if (state.document) state.retired.add(state.document);
    state.model = { revision: m.revision, slides: m.slides, anchors: m.anchors, drivable: m.drivable };
    state.document = m.document;
    state.index = 0;
    state.key = undefined;
    report();
  } else if (livePosition(event, readOrigin, frame.contentWindow)) {
    const m = event.data;
    if (!state.model || state.retired.has(m.document) || m.document !== state.document || m.revision !== state.model.revision) return;
    state.index = m.index;
    state.key = m.index ? m.key : undefined;
    report(m.request);
    if (!m.index) state.retired.add(m.document);
  }
});
const show = (linkState) => {
  status.hidden = linkState !== 'lost';
  if (linkState === 'linked') report();
};
const id = location.hash.slice(1);
if (/^[0-9a-f]{32}$/.test(id))
  link = presenterLink(id, 'audience', show, (m) => {
    if (m.type === 'goto' && Number.isSafeInteger(m.index) && m.index > 0 && m.index <= 1000
      && Number.isSafeInteger(m.request) && m.request > 0) go(m);
  });
else show('lost');
// A new console reuses this window by name and changes only the fragment: reload to join its channel.
addEventListener('hashchange', () => location.reload());
addEventListener('resize', () => { if (state.index) report(); });
const keys = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Home', 'End'];
document.addEventListener('keydown', (event) => {
  if (!link || !link.linked() || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || !keys.includes(event.key)) return;
  event.preventDefault();
  link.post({ type: 'key', key: event.key });
});
})();`
