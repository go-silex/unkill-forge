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
    const mode = hashed >= 0 ? hashModeOf(win.location.hash, model.slides) : idMode ? 'id' : null;
    model.drivable = Boolean(model.reveal || mode);
    let last = 0;
    let wanted = null;
    let scheduled = 0;
    let active = true;
    const current = () => active && room.frame.contentDocument === doc;
    const report = (index, request) => {
      const slide = model.slides[index];
      room.post({ forge: 1, type: 'live-position', ...scope, index: slide?.index || 0, key: slide?.key, request });
    };
    const observe = () => {
      if (!current()) return;
      const index = liveIndex(model, win);
      if (index < 0 || (wanted && index !== wanted.index - 1)) return;
      if (wanted || index !== model.current) report(index, wanted ? last : 0);
      model.current = index;
      wanted = null;
    };
    const sample = () => {
      if (!current() || scheduled || !model.slides.length) return;
      scheduled = win.requestAnimationFrame(() => {
        scheduled = 0;
        observe();
      });
    };
    const events = ['hashchange', 'animationstart', 'animationend', 'animationcancel', 'transitionrun', 'transitionstart', 'transitionend', 'transitioncancel', 'resize'];
    const close = () => {
      if (!active) return;
      active = false;
      if (scheduled) win.cancelAnimationFrame(scheduled);
      for (const event of events) win.removeEventListener(event, sample, true);
      if (typeof model.reveal?.off === 'function') {
        try { model.reveal.off('slidechanged', sample); } catch { /* a deck may omit events */ }
      }
      report(-1, last);
    };
    if (model.slides.length) {
      for (const event of events) win.addEventListener(event, sample, true);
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
        } else changeLiveFragment(win, doc, hash);
        sample();
      },
    };
  }

  function changeLiveFragment(win, doc, hash) {
    // Keep the native hashchange, but not the browser scrolling a deck to the ID as if it were a page anchor.
    if (win.location.hash === hash) return;
    const anchor = doc.getElementById(hashValue(hash));
    if (!anchor) { win.location.hash = hash; return; }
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

  function liveIndex(model, win) {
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
    return marker >= 0 ? marker : only((el) => hasLiveContent(el, win));
  }

  function hasLiveContent(slide, win) {
    // A slide's box can be on screen while all its actual content is still hidden.
    const renderable = (style) => style.display !== 'none' && style.contentVisibility !== 'hidden' && style.opacity !== '0';
    const clip = (el, style, rect) => {
      if (style.overflowX === 'visible' && style.overflowY === 'visible') return rect;
      const bounds = el.getBoundingClientRect();
      return {
        left: style.overflowX === 'visible' ? rect.left : Math.max(rect.left, bounds.left),
        right: style.overflowX === 'visible' ? rect.right : Math.min(rect.right, bounds.right),
        top: style.overflowY === 'visible' ? rect.top : Math.max(rect.top, bounds.top),
        bottom: style.overflowY === 'visible' ? rect.bottom : Math.min(rect.bottom, bounds.bottom),
      };
    };
    const visit = (el, style, rect) => {
      if (!renderable(style) || rect.left >= rect.right || rect.top >= rect.bottom) return false;
      if (style.visibility === 'visible' && (/^(IMG|SVG|CANVAS|VIDEO|IFRAME)$/i.test(el.tagName) ||
          Array.prototype.some.call(el.childNodes, (node) => node.nodeType === 3 && node.textContent.trim()))) {
        const box = el.getBoundingClientRect();
        if (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top &&
            box.left < box.right && box.top < box.bottom) return true;
      }
      const inner = clip(el, style, rect);
      for (const child of el.children) if (visit(child, win.getComputedStyle(child), inner)) return true;
      return false;
    };
    let rect = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
    for (let el = slide.parentElement; el; el = el.parentElement) {
      const style = win.getComputedStyle(el);
      if (!renderable(style)) return false;
      rect = clip(el, style, rect);
    }
    return visit(slide, win.getComputedStyle(slide), rect);
  }
`
