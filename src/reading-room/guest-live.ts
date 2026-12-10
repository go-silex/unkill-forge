// Browser source inlined into the guest script.
export const guestLiveSource = `
  function liveMode(doc, win, model) {
    const api = win.Reveal;
    if (model.reveal === api && api && typeof api.getSlides === 'function' &&
        typeof api.getCurrentSlide === 'function' && typeof api.slide === 'function' && model.slides.length) return 'reveal';
    const declarations = walk(doc.head, (el) => el.tagName === 'META' && el.getAttribute('name') === 'forge-live-navigation');
    if (declarations.length !== 1 || !model.slides.length) return null;
    const mode = declarations[0].getAttribute('content');
    if (!['hash-id', 'hash-index', 'hash-slash-index'].includes(mode)) return null;
    if (mode === 'hash-id') {
      const ids = model.slides.map(({ el }) => el.id);
      const unique = new Set(ids);
      if (ids.some((id) => !id) || unique.size !== ids.length) return null;
      const all = walk(doc.documentElement, (el) => unique.has(el.id));
      if (all.length !== ids.length) return null;
    }
    return mode;
  }
  function attachLive(room, model, win, doc, mode) {
    const navigation = win.performance?.getEntriesByType('navigation')[0];
    const receipts = navigation?.serverTiming?.filter((item) => item.name === 'forge-revision');
    const value = receipts?.length === 1 ? receipts[0].description : '';
    const revision = /^[1-9][0-9]*$/.test(value) ? Number(value) : 0;
    if (!Number.isSafeInteger(revision) || !revision) return null;
    const pages = navigation?.serverTiming?.filter((item) => item.name === 'forge-page');
    let path;
    try { path = pages?.length === 1 && typeof pages[0].description === 'string' ? decodeURIComponent(pages[0].description) : ''; }
    catch { return null; }
    if (!validPath(path)) return null;
    const document = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const scope = { document, revision };
    let last = 0;
    let wanted = null;
    const pending = new Map();
    let active = true;
    let previous = -1;
    const current = () => active && room.frame.contentDocument === doc && room.win === win;
    const report = (index, request) => {
      const slide = model.slides[index];
      const message = { forge: 1, type: 'live-position', ...scope, index: slide ? slide.index : 0, request };
      if (slide?.key) message.key = slide.key;
      room.post(message);
    };
    const sample = () => {
      if (!current()) return;
      const index = liveIndex(model, mode);
      if (index < 0) return;
      for (const [target, entry] of pending) {
        if (target !== index) entry.blocked = false;
      }
      const entry = pending.get(index);
      const matched = entry && entry.count === 1 && !entry.blocked;
      if (matched) pending.delete(index);
      const acknowledged = matched && wanted && wanted.index - 1 === index;
      if (acknowledged || index !== previous) report(index, acknowledged ? last : 0);
      previous = index;
      if (acknowledged) wanted = null;
    };
    const close = () => {
      if (!active) return;
      active = false;
      win.removeEventListener('hashchange', sample);
      if (mode === 'reveal' && typeof model.reveal.off === 'function') model.reveal.off('slidechanged', sample);
      report(-1, last);
    };
    win.addEventListener('hashchange', sample);
    if (mode === 'reveal' && typeof model.reveal.on === 'function') model.reveal.on('slidechanged', sample);
    win.addEventListener('pagehide', close, { once: true });
    return {
      scope, path, close, sample,
      goto(message) {
        if (!current() || Object.keys(message).sort().join(',') !== 'document,forge,index,request,revision,type' ||
            message.document !== document || message.revision !== revision || !Number.isSafeInteger(message.request) ||
            message.request <= last || !Number.isSafeInteger(message.index)) return;
        const slide = model.slides[message.index - 1];
        if (!slide) return;
        const index = slide.index - 1;
        const entry = pending.get(index);
        const blocked = pending.size > 0 && liveIndex(model, mode) === index;
        if (entry) {
          entry.count = 2;
          entry.blocked ||= blocked;
        } else pending.set(index, { count: 1, blocked });
        last = message.request;
        wanted = slide;
        if (mode === 'reveal') {
          const indices = typeof model.reveal.getIndices === 'function' ? model.reveal.getIndices(slide.el) : null;
          model.reveal.slide(Number.isInteger(indices?.h) ? indices.h : slide.index - 1, indices?.v || 0);
        } else {
          const hash = mode === 'hash-id' ? '#' + encodeURIComponent(slide.el.id) :
            mode === 'hash-index' ? '#' + slide.index : '#/' + slide.index;
          changeLiveFragment(win, doc, model.slides, hash);
        }
        sample();
      },
    };
  }
  function liveIndex(model, mode) {
    if (mode === 'reveal') {
      const current = model.reveal.getCurrentSlide();
      return model.slides.findIndex((slide) => slide.el === current);
    }
    let marked = -1, enabled = -1;
    for (let index = 0; index < model.slides.length; index++) {
      const el = model.slides[index].el;
      if (markedCurrent(el, model.classes)) marked = marked === -1 ? index : -2;
      if (el.getAttribute('inert') === null) enabled = enabled === -1 ? index : -2;
    }
    if (marked !== -1) return marked;
    return model.slides.length > 1 ? enabled : -1;
  }
  function changeLiveFragment(win, doc, slides, hash) {
    if (win.location.hash === hash) return;
    const anchor = doc.getElementById(hashValue(hash));
    if (!anchor) { win.location.hash = hash; return; }
    const first = slides[0].el;
    const position = win.getComputedStyle(first).position;
    const stacked = (position === 'absolute' || position === 'fixed') && slides.every(({ el }) =>
      el.parentElement === first.parentElement && el.offsetParent === first.offsetParent &&
      el.offsetTop === first.offsetTop && el.offsetLeft === first.offsetLeft && win.getComputedStyle(el).position === position);
    if (!stacked) { win.location.hash = hash; return; }
    const x = win.scrollX, y = win.scrollY, offsets = [];
    for (let el = anchor.parentElement; el && el !== doc.scrollingElement; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) offsets.push([el, el.scrollLeft, el.scrollTop]);
    }
    win.location.hash = hash;
    for (const [el, left, top] of offsets) {
      if (el.scrollLeft !== left || el.scrollTop !== top || win.getComputedStyle(el).scrollBehavior === 'smooth') {
        el.scrollTo({ left, top, behavior: 'instant' });
      }
    }
    if (win.scrollX !== x || win.scrollY !== y || win.getComputedStyle(doc.documentElement).scrollBehavior === 'smooth') {
      win.scrollTo({ left: x, top: y, behavior: 'instant' });
    }
  }
`
