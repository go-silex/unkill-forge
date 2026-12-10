// Included in the guest script; uses its deck inventory and native adapters.
export const guestLiveSource = String.raw`
  function attachLive(room, model, win, doc) {
    const navigation = win.performance.getEntriesByType('navigation')[0];
    const receipts = navigation?.serverTiming?.filter((item) => item.name === 'forge-revision');
    const value = receipts?.length === 1 ? receipts[0].description : '';
    const revision = /^[1-9][0-9]*$/.test(value) ? Number(value) : 0;
    if (!revision || !Number.isSafeInteger(revision)) return null;

    const document = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const scope = { document, revision };
    // Addressability is enough to offer a command, never enough to report a position.
    const ids = model.slides.map((slide) => slide.el.id);
    const idMode = ids.length > 1 && ids.every((id) => id && !/^\/?\d+$/.test(id)) && new Set(ids).size === ids.length;
    const hashed = hashIndex(win.location.hash, model.slides);
    const positional = ids.length > 1 && ids.every((id) => !id) && !model.keyed && markerAt(model) >= 0;
    const mode = hashed >= 0 ? hashModeOf(win.location.hash, model.slides) : idMode ? 'id' : positional ? 'index' : null;
    model.drivable = Boolean(model.reveal || mode);
    let last = 0;
    let wanted = null;
    let active = true;
    const current = () => active && room.frame.contentDocument === doc;
    const report = (index, request) => {
      const slide = model.slides[index];
      room.post({ forge: 1, type: 'live-position', ...scope, index: slide?.index || 0, key: slide?.key, request });
    };
    const sample = () => {
      if (!current() || !model.slides.length) return;
      const index = liveIndex(model);
      if (index < 0 || (wanted && index !== wanted.index - 1)) return;
      if (wanted || index !== model.current) report(index, wanted ? last : 0);
      model.current = index;
      wanted = null;
    };
    // A native fragment event can prompt a fresh read but cannot confirm the position.
    const close = () => {
      if (!active) return;
      active = false;
      win.removeEventListener('hashchange', sample);
      if (typeof model.reveal?.off === 'function') {
        try { model.reveal.off('slidechanged', sample); } catch { /* a deck may omit events */ }
      }
      report(-1, last);
    };
    if (model.slides.length) {
      win.addEventListener('hashchange', sample);
      if (typeof model.reveal?.on === 'function') {
        try { model.reveal.on('slidechanged', sample); } catch { /* a deck may omit events */ }
      }
    }
    win.addEventListener('pagehide', close, { once: true });
    return {
      scope, close, sample,
      goto(message) {
        if (!current()) return;
        if (message.anchor !== undefined) return go(room, message);
        if (message.document !== document || message.revision !== revision ||
            !Number.isSafeInteger(message.request) || message.request <= last || !Number.isSafeInteger(message.index) ||
            message.key !== undefined || !model.drivable) return;
        const slide = model.slides[message.index - 1];
        if (!slide) return;
        let hash;
        if (!model.reveal) {
          if (mode === 'id' && (!slide.el.id || ids.indexOf(slide.el.id) !== ids.lastIndexOf(slide.el.id))) return;
          hash = mode === 'id' ? '#' + encodeURIComponent(slide.el.id) : hashFor(slide, mode);
        }
        last = message.request;
        wanted = slide;
        if (model.reveal) {
          const indices = model.reveal.getIndices?.(slide.el);
          model.reveal.slide(Number.isInteger(indices?.h) ? indices.h : slide.index - 1, indices?.v || 0);
        } else changeLiveFragment(win, doc, model.slides, hash);
        sample();
      },
    };
  }

  function changeLiveFragment(win, doc, slides, hash) {
    if (win.location.hash === hash) return;
    const anchor = doc.getElementById(hashValue(hash));
    if (!anchor) { win.location.hash = hash; return; }
    const first = slides[0].el;
    const position = win.getComputedStyle(first).position;
    // A native anchor should scroll a flow deck. Only suppress that scroll for an explicit layout stack,
    // with an identical layout origin before transforms; this says nothing about slide activation.
    const stacked = (position === 'absolute' || position === 'fixed') && slides.every(({ el }) =>
      el.parentElement === first.parentElement && el.offsetParent === first.offsetParent &&
      el.offsetTop === first.offsetTop && el.offsetLeft === first.offsetLeft &&
      win.getComputedStyle(el).position === position);
    if (!stacked) { win.location.hash = hash; return; }
    const x = win.scrollX;
    const y = win.scrollY;
    const offsets = [];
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

  function liveIndex(model) {
    const reveal = model.reveal?.getCurrentSlide?.();
    if (reveal) return model.slides.findIndex((slide) => slide.el === reveal);
    const only = (matches) => {
      let found = -1;
      for (const [index, slide] of model.slides.entries()) {
        if (!matches(slide.el)) continue;
        if (found >= 0) return -1;
        found = index;
      }
      return found;
    };
    const marker = only((el) => markedCurrent(el, model.classes));
    if (marker >= 0) return marker;
    // When the author makes all but one slide inert, the remaining slide is the active one.
    // This is an activation signal, not a claim about occlusion or completed animation.
    return model.slides.length > 1 ? only((el) => el.getAttribute('inert') === null) : -1;
  }
`
