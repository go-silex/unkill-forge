import { guestAnchorSource } from './guest-anchor'
import { guestDetectSource } from './guest-detect'
import { guestHighlightSource } from './guest-highlight'
import { guestLiveSource } from './guest-live'
export const guestScript = `(() => {
  if (window.parent === window) return;
${guestDetectSource}
${guestAnchorSource}
${guestHighlightSource}
${guestLiveSource}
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
    live: null,
    explicit: false,
    generation: 0,
    post(message) {
      window.parent.postMessage(message, room.manageOrigin);
    },
  };
  frame.addEventListener('load', async () => {
    const generation = ++room.generation;
    if (room.live) room.live.close();
    room.live = null;
    room.explicit = false;
    if (room.observer) room.observer.disconnect();
    room.model = null;
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return;
    room.win = win;
    room.doc = doc;
    room.highlights = new Map();
    room.shown = shownPath(win, room) || room.entryPath;
    const model = detect(doc, win, room.classes);
    const mode = root.dataset.live === '1' ? liveMode(doc, win, model) : null;
    if (mode) {
      room.explicit = true;
      room.live = attachLive(room, model, win, doc, mode);
      if (room.live) room.shown = room.live.path;
      model.drivable = Boolean(room.live);
    } else if (model.reveal) model.drivable = true;
    else if (model.slides.length) {
      const marked = markerAt(model);
      const hashed = hashIndex(win.location.hash, model.slides);
      if (marked < 0 && hashed >= 0) {
        model.drivable = true;
        model.hashMode = hashModeOf(win.location.hash, model.slides);
      } else {
        const mode = await probeMode(model, win);
        model.drivable = mode !== null;
        model.hashMode = mode;
      }
    }
    if (generation !== room.generation) return;
    room.model = model;
    const ready = {
      forge: 1,
      type: 'ready',
      path: room.shown,
      revision: room.live ? room.live.scope.revision : room.revision,
      slides: model.slides.map(payloadSlide),
      anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
      drivable: model.drivable,
      keyed: model.keyed,
    };
    if (room.explicit) {
      ready.liveReady = Boolean(room.live);
      if (room.live) ready.document = room.live.scope.document;
    }
    room.post(ready);
    if (room.explicit) room.live?.sample();
    else {
      model.current = currentAt(model, win);
      if (model.current >= 0) room.post(slideMessage(model.slides[model.current]));
    }
    room.post({ forge: 1, type: 'selection', target: null });
    win.addEventListener('hashchange', () => { if (!room.explicit && room.doc === doc) emit(room); });
    if (typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(() => {
        if (room.doc !== doc) return;
        if (room.explicit) room.live?.sample();
        else emit(room);
      });
      room.observer.observe(doc.documentElement || doc.body, {
        attributes: true,
        subtree: true,
        attributeFilter: room.explicit ? ['class', 'aria-current', 'inert'] : ['class', 'aria-current'],
      });
    }
    if (!room.explicit && model.reveal && typeof model.reveal.on === 'function') {
      try { model.reveal.on('slidechanged', () => { if (room.doc === doc) emit(room); }); } catch { /* a deck may omit events */ }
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
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== room.manageOrigin) return;
    const message = event.data;
    if (!message || message.forge !== 1) return;
    if (message.type === 'goto') {
      if (room.explicit) room.live?.goto(message);
      else if (!('document' in message) && !('revision' in message) && !('request' in message)) go(room, message);
    }
    else if (message.type === 'highlight') highlight(room, message);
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
