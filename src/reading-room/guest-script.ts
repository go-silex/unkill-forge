import { guestAnchorSource } from './guest-anchor'
import { guestDetectSource } from './guest-detect'
import { guestHighlightSource } from './guest-highlight'
import { guestMotionSource } from './guest-motion'
import { guestPreviewSource } from './guest-preview'
export const guestScript = `(() => {
  if (window.parent === window) return;
${guestDetectSource}
${guestAnchorSource}
${guestHighlightSource}
${guestMotionSource}
${guestPreviewSource}
  const root = document.getElementById('forge-guest');
  const frame = document.getElementById('forge-guest-frame').content.firstElementChild;
  const room = {
    frame,
    manageOrigin: root.dataset.manageOrigin,
    entryPath: root.dataset.path,
    revision: Number(root.dataset.revision),
    documentRevision: 0,
    classes: (root.dataset.slideClasses || '').split(',').map((item) => item.trim()).filter(Boolean),
    presenting: root.dataset.presenting,
    trip: null,
    queued: null,
    preview: 0,
    prefix: artefactPrefix(frame.src),
    model: null,
    win: null,
    doc: null,
    shown: root.dataset.path,
    highlights: new Map(),
    observer: null,
    post(message) {
      window.parent.postMessage(message, room.manageOrigin);
    },
  };
  if (room.presenting === 'preview') room.paint = guestPreview(frame, room.post);
  frame.addEventListener('load', loaded);
  function departed(doc) {
    if (room.doc !== doc) return;
    room.observer?.disconnect();
    if (room.trip?.phase !== 'reload') stopMotion(room);
    room.doc = null;
    room.model = null;
  }
  async function loaded() {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return;
    if (room.observer) room.observer.disconnect();
    room.model = null;
    room.doc = doc;
    room.paint?.watch(doc, win, departed, loaded);
    if (room.presenting) {
      // Bind the bytes to the document's own response, even on a same-path reload.
      const timing = win.performance.getEntriesByType('navigation')[0]?.serverTiming;
      room.documentRevision = Number(timing?.find((metric) => metric.name === 'forge-revision')?.description);
      if (Number.isSafeInteger(room.documentRevision) && room.documentRevision > room.revision) {
        stopMotion(room);
        window.location.reload();
        return;
      }
    }
    const path = shownPath(win, room) || room.entryPath;
    const reload = room.trip?.phase === 'reload' && path === room.shown ? room.trip : null;
    if (!reload) stopMotion(room);
    room.win = win;
    room.highlights = new Map();
    room.shown = path;
    const model = detect(doc, win, room.classes);
    if (model.reveal) model.drivable = true;
    else if (model.slides.length) {
      const marked = markerAt(model);
      const hashed = hashIndex(win.location.hash, model.slides);
      // The starting fragment names the deck's route, not the displayed slide.
      if (hashed >= 0 && (marked < 0 || (room.presenting && marked === hashed))) {
        model.drivable = true;
        model.hashMode = hashModeOf(win.location.hash, model.slides);
      } else {
        const mode = await probeMode(model, win, room.presenting);
        model.drivable = mode !== null;
        model.hashMode = mode;
      }
    }
    if (room.doc !== doc) return;
    room.model = model;
    const current = room.presenting && model.slides.length ? shownSlide(room) : currentAt(model, win);
    const route = room.presenting && current < 0 ? hashIndex(win.location.hash, model.slides) + 1 : 0;
    if (!reload) room.post({
      forge: 1,
      type: 'ready',
      path: room.shown,
      revision: room.revision,
      slides: model.slides.map(payloadSlide),
      anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
      drivable: model.drivable,
      keyed: model.keyed,
      ...(route ? { route } : {}),
    });
    const queued = room.queued;
    room.queued = null;
    if (queued) {
      stopMotion(room);
      go(room, queued);
    } else if (reload && room.trip === reload) {
      clearTimeout(reload.timer);
      reload.phase = 'verify';
      reload.from = null;
      reload.to = model.slides[reload.index - 1]?.el;
      reload.effects = null;
      reload.document = doc;
      reload.started = performance.now();
      checkMotion(room, reload);
    } else reportSlide(room, current);
    room.post({ forge: 1, type: 'selection', target: null });
    win.addEventListener('hashchange', () => emit(room));
    if (room.presenting && model.slides.length) {
      const revisit = () => { if (room.doc === doc) emit(room); };
      for (const event of ['scroll', 'transitionend', 'animationend']) win.addEventListener(event, revisit, true);
    }
    if (typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(() => emit(room));
      room.observer.observe(doc.documentElement || doc.body, {
        attributes: true,
        subtree: true,
        attributeFilter: ['class', 'aria-current'],
      });
    }
    if (model.reveal && typeof model.reveal.on === 'function') {
      try { model.reveal.on('slidechanged', () => emit(room)); } catch { /* a deck may omit events */ }
    }
    let before;
    let selectionStart;
    let selectionChanged = false;
    const sameSelection = (selection) => before && selection &&
      before.anchor === selection.anchorNode && before.anchorOffset === selection.anchorOffset &&
      before.focus === selection.focusNode && before.focusOffset === selection.focusOffset;
    doc.addEventListener('selectionchange', () => {
      if (before && !selectionChanged && !sameSelection(win.getSelection())) selectionChanged = true;
      postSelection(room);
    });
    if (model.slides.length) {
      win.addEventListener('pointerdown', () => {
        const selection = win.getSelection();
        before = selection?.isCollapsed === false ? {
          anchor: selection.anchorNode, anchorOffset: selection.anchorOffset,
          focus: selection.focusNode, focusOffset: selection.focusOffset,
        } : null;
        selectionStart = null;
        selectionChanged = false;
      }, true);
      win.addEventListener('selectstart', (event) => {
        if (before) selectionStart = event;
      }, true);
      win.addEventListener('click', (event) => {
        if (!event.detail) return;
        const selection = win.getSelection();
        // Browsers can keep the old range through a plain click, or coalesce a re-selection's changes.
        const keptRange = event.detail === 1 && !selectionChanged &&
          (!selectionStart || selectionStart.defaultPrevented) && sameSelection(selection);
        before = null;
        if (selection?.isCollapsed !== false || keptRange) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    }
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== room.manageOrigin) return;
    const message = event.data;
    if (!message || message.forge !== 1) return;
    if (message.type === 'goto') {
      if (room.presenting && (!room.model || room.trip?.phase === 'reload')) {
        const token = message.preview;
        if (room.presenting === 'preview' &&
            (!Number.isSafeInteger(token) || token <= (room.queued?.preview ?? room.preview) || message.revision !== room.revision)) return;
        const trip = room.trip;
        if (!room.queued && trip && trip.index === message.index && message.key === undefined && message.anchor === undefined) {
          if (token && room.presenting === 'preview') room.preview = trip.token = token;
        } else room.queued = message;
      } else go(room, message);
    } else if (message.type === 'highlight') highlight(room, message);
    else if (message.type === 'clear') clearHighlights(room, message);
  });
  root.replaceChildren(frame);

  function artefactPrefix(src) {
    const url = new URL(src);
    const match = url.pathname.match(/^\\/a\\/[^/]+\\//);
    return match ? url.origin + match[0] : '';
  }
  function inArtefact(win, prefix) {
    try { return Boolean(prefix) && win.location.href.split('#')[0].indexOf(prefix) === 0; }
    catch { return false; }
  }
  function shownPath(win, state) {
    const url = new URL(win.location.href);
    const entry = new URL(state.frame.src);
    if (url.origin !== entry.origin) return '';
    if (url.pathname === entry.pathname) return state.entryPath;
    if (!state.prefix || url.href.split('#')[0].indexOf(state.prefix) !== 0) return '';
    let path = '';
    try { path = url.pathname.slice(new URL(state.prefix).pathname.length).split('/').map((part) => decodeURIComponent(part)).join('/'); }
    catch { return ''; }
    return validPath(path) ? path : '';
  }
  function validPath(path) {
    if (typeof path !== 'string' || path.length < 1 || path.length > 512) return false;
    if (path.charAt(0) === '/' || path.charAt(path.length - 1) === '/') return false;
    if (path.indexOf('//') !== -1 || path.startsWith('.') || path.indexOf('/.') !== -1) return false;
    for (let i = 0; i < path.length; i++) {
      const code = path.charCodeAt(i);
      if (code < 32 || code === 92) return false;
    }
    return true;
  }
})();`

export async function guestScriptSource() {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(guestScript)))
  let binary = ''
  for (const byte of digest) binary += String.fromCharCode(byte)
  return `'sha256-${btoa(binary)}'`
}
