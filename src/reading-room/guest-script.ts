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
    live: null,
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
  frame.addEventListener('load', async () => {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    room.live?.close();
    room.live = null;
    room.observer?.disconnect();
    if (!win || !doc || !doc.body || !inArtefact(win, room.prefix)) return;
    room.win = win;
    room.doc = doc;
    room.highlights = new Map();
    room.shown = shownPath(win, room) || room.entryPath;
    const model = detect(doc, win, room.classes);
    const liveMode = root.dataset.live === '1';
    const live = liveMode ? attachLive(room, model, win, doc) : null;
    if (liveMode) {
      room.live = live;
      if (!live) return;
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
    if (frame.contentDocument !== doc) return;
    room.model = model;
    room.post({
      forge: 1,
      type: 'ready',
      path: room.shown,
      revision: room.revision,
      ...live?.scope,
      slides: model.slides.map(payloadSlide),
      anchors: model.anchors.map((item) => ({ id: item.id, title: item.title })),
      drivable: model.drivable,
      keyed: model.keyed,
    });
    if (live) live.sample();
    else {
      model.current = currentAt(model, win);
      if (model.current >= 0) room.post(slideMessage(model.slides[model.current]));
    }
    room.post({ forge: 1, type: 'selection', target: null });
    const update = live ? live.sample : () => {
      if (frame.contentDocument === doc) emit(room);
    };
    if (!live) win.addEventListener('hashchange', update);
    if (typeof MutationObserver === 'function') {
      room.observer = new MutationObserver(update);
      room.observer.observe(doc.documentElement || doc.body, live ? {
        attributes: true, subtree: true, childList: true, characterData: true,
      } : {
        attributes: true, subtree: true, attributeFilter: ['class', 'aria-current'],
      });
    }
    if (!live && model.reveal && typeof model.reveal.on === 'function') {
      try { model.reveal.on('slidechanged', update); } catch { /* a deck may omit events */ }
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
      if (root.dataset.live !== '1') go(room, message);
      else room.live?.goto(message);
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
