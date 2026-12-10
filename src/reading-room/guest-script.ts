import { guestAnchorSource } from './guest-anchor'
import { guestDetectSource } from './guest-detect'
import { guestHighlightSource } from './guest-highlight'
import { guestMotionSource } from './guest-motion'
export const guestScript = `(() => {
  if (window.parent === window) return;
${guestDetectSource}
${guestAnchorSource}
${guestHighlightSource}
${guestMotionSource}
  const root = document.getElementById('forge-guest');
  const frame = document.getElementById('forge-guest-frame').content.firstElementChild;
  const room = {
    frame,
    manageOrigin: root.dataset.manageOrigin,
    entryPath: root.dataset.path,
    revision: Number(root.dataset.revision),
    classes: (root.dataset.slideClasses || '').split(',').map((item) => item.trim()).filter(Boolean),
    prefix: artefactPrefix(frame.src),
    model: null,
    win: null,
    doc: null,
    shown: root.dataset.path,
    highlights: new Map(),
    observer: null,
    hashCheck: null,
    preview: null,
    reloading: false,
    queued: null,
    deferredFocus: null,
    focusGeneration: 0,
    post(message) {
      window.parent.postMessage(message, room.manageOrigin);
    },
  };
  frame.addEventListener('load', async () => {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return;
    if (room.observer) room.observer.disconnect();
    cancelHashCheck(room);
    const reloaded = room.reloading;
    const repeat = reloaded && room.preview &&
      { forge: 1, type: 'goto', index: room.preview.slide.index, preview: room.preview.token };
    clearPreview(room);
    const previousPath = room.shown;
    room.model = null;
    room.win = win;
    room.doc = doc;
    room.highlights = new Map();
    room.shown = shownPath(win, room) || room.entryPath;
    const model = detect(doc, win, room.classes);
    if (model.reveal) model.drivable = true;
    else if (model.slides.length) {
      const marked = markerAt(model);
      const hashed = hashIndex(win.location.hash, model.slides);
      if (hashed >= 0 && (marked < 0 || marked === hashed)) {
        model.drivable = true;
        model.hashMode = hashModeOf(win.location.hash, model.slides);
      } else {
        const mode = await probeMode(model, win);
        model.drivable = mode !== null;
        model.hashMode = mode;
      }
    }
    if (room.doc !== doc) return;
    room.model = model;
    room.reloading = false;
    if (!reloaded || previousPath !== room.shown || !root.dataset.presenting) room.post({
      forge: 1,
      type: 'ready',
      path: room.shown,
      revision: room.revision,
      slides: model.slides.map(payloadSlide),
      anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
      drivable: model.drivable,
      keyed: model.keyed,
    });
    room.post({ forge: 1, type: 'selection', target: null });
    const queued = room.queued || repeat;
    room.queued = null;
    if (queued) go(room, queued);
    else emit(room);
    resumeHighlight(room);
    win.addEventListener('hashchange', () => emit(room));
    if (typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(() => emit(room));
      room.observer.observe(doc.documentElement || doc.body, {
        attributes: true,
        subtree: true,
        attributeFilter: ['class', 'aria-current', 'inert'],
      });
    }
    if (model.reveal && typeof model.reveal.on === 'function') {
      try { model.reveal.on('slidechanged', () => emit(room)); } catch { /* a deck may omit events */ }
    }
    doc.addEventListener('selectionchange', () => postSelection(room));
    if (model.slides.length && !root.dataset.presenting) {
      let before;
      let dragged = false;
      win.addEventListener('pointerdown', (event) => {
        const selection = win.getSelection();
        before = selection?.isCollapsed === false ? {
          anchor: selection.anchorNode, anchorOffset: selection.anchorOffset,
          focus: selection.focusNode, focusOffset: selection.focusOffset,
          id: event.pointerId, x: event.clientX, y: event.clientY,
        } : null;
        dragged = false;
      }, true);
      win.addEventListener('pointermove', (event) => {
        if (before && event.pointerId === before.id &&
            (Math.abs(event.clientX - before.x) > 2 || Math.abs(event.clientY - before.y) > 2)) dragged = true;
      }, true);
      win.addEventListener('click', (event) => {
        if (!event.detail) return;
        const selection = win.getSelection();
        const previous = before;
        before = null;
        if (selection?.isCollapsed !== false) return;
        // A later simple click can leave the old range in place until the click default runs.
        if (event.detail === 1 && !dragged && previous &&
            previous.anchor === selection.anchorNode && previous.anchorOffset === selection.anchorOffset &&
            previous.focus === selection.focusNode && previous.focusOffset === selection.focusOffset) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    }
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== room.manageOrigin) return;
    const message = event.data;
    if (!message || message.forge !== 1) return;
    if (message.type === 'goto') go(room, message);
    else if (message.type === 'highlight') {
      if (typeof message.focus === 'string') {
        room.focusGeneration++;
        if (room.hashCheck || room.reloading) {
          room.deferredFocus = message;
          return;
        }
      }
      highlight(room, message);
    } else if (message.type === 'clear') {
      if (message.handles === undefined ||
          (Array.isArray(message.handles) && message.handles.includes(room.deferredFocus?.focus))) room.deferredFocus = null;
      room.focusGeneration++;
      clearHighlights(room, message);
    }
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
