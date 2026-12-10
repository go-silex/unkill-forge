// Browser source inlined into the guest script. No template placeholders.
export const guestDetectSource = `
  function collapse(value) {
    return value.replace(/\\s+/g, ' ').trim();
  }
  function walk(root, visit) {
    const found = [];
    const step = (el) => {
      if (visit(el)) found.push(el);
      for (const child of el.children) step(child);
    };
    if (root) step(root);
    return found;
  }
  function heading(el) {
    return walk(el, (node) => /^h[1-3]$/i.test(node.tagName))[0] || null;
  }
  function titleOf(el) {
    const node = heading(el);
    const raw = node ? node.textContent : el.getAttribute('aria-label') || '';
    return collapse(raw).slice(0, 200);
  }
  function revealApi(win) {
    const reveal = win.Reveal;
    if (!reveal || typeof reveal.getSlides !== 'function' || typeof reveal.slide !== 'function') return null;
    return reveal;
  }
  function slideRecord(el, index, key) {
    const slide = { el, index, title: titleOf(el) };
    if (key) slide.key = key;
    return slide;
  }
  function detect(doc, win, classes) {
    const marked = walk(doc.body, (el) => el.getAttribute('data-forge-slide') !== null).slice(0, 1000);
    const base = { classes, current: -1, drivable: false, hashMode: null, anchors: [] };
    if (marked.length) {
      const keys = marked.map((el) => (el.getAttribute('data-forge-slide') || '').trim());
      const keyed = keys.every((key) => key.length > 0 && key.length <= 100) && new Set(keys).size === keys.length;
      return {
        ...base,
        kind: 'deck',
        keyed,
        reveal: revealApi(win),
        slides: marked.map((el, index) => slideRecord(el, index + 1, keyed ? keys[index] : '')),
      };
    }
    const reveal = revealApi(win);
    if (reveal) {
      const slides = Array.from(reveal.getSlides()).filter((el) => el && el.nodeType === 1).slice(0, 1000);
      return {
        ...base,
        kind: 'deck',
        keyed: false,
        reveal,
        slides: slides.map((el, index) => slideRecord(el, index + 1, '')),
      };
    }
    const sections = walk(doc.body, (el) => el.tagName === 'SECTION' && el.classList.contains('slide')).slice(0, 1000);
    if (sections.length) {
      return {
        ...base,
        kind: 'deck',
        keyed: false,
        reveal: null,
        slides: sections.map((el, index) => slideRecord(el, index + 1, '')),
      };
    }
    const anchors = walk(doc.body, (el) => el.tagName === 'SECTION' && el.id && el.id.length <= 512).slice(0, 1000);
    return {
      ...base,
      kind: 'page',
      keyed: false,
      reveal: null,
      slides: [],
      anchors: anchors.map((el) => ({ el, id: el.id, title: titleOf(el) })),
    };
  }
  function markedCurrent(el, classes) {
    const aria = el.getAttribute('aria-current');
    if (aria !== null && aria !== 'false') return true;
    if (el.classList.contains('active')) return true;
    return classes.some((name) => el.classList.contains(name));
  }
  function hashValue(hash) {
    if (!hash || hash === '#') return '';
    try { return decodeURIComponent(hash.slice(1)); } catch { return ''; }
  }
  function hashIndex(hash, slides) {
    const value = hashValue(hash);
    if (/^\\/?\\d+$/.test(value)) {
      const index = Number(value.replace(/^\\//, ''));
      return index >= 1 && index <= slides.length ? index - 1 : -1;
    }
    return value ? slides.findIndex((slide) => slide.el.id === value) : -1;
  }
  function hashModeOf(hash, slides) {
    const value = hashValue(hash);
    if (/^\\d+$/.test(value)) return 'index';
    if (/^\\/\\d+$/.test(value)) return 'slash';
    return value && slides.some((slide) => slide.el.id === value) ? 'id' : null;
  }
  function hashFor(slide, mode) {
    if (mode === 'id' && slide.el.id) return '#' + slide.el.id;
    if (mode === 'slash') return '#/' + slide.index;
    return '#' + slide.index;
  }
  function markerAt(model) {
    const declared = model.slides.findIndex((slide) => markedCurrent(slide.el, model.classes));
    if (declared >= 0) return declared;
    let active = -1;
    for (const [index, slide] of model.slides.entries()) {
      if (slide.el.inert) continue;
      if (active >= 0) return -1;
      active = index;
    }
    return model.slides.length > 1 ? active : -1;
  }
  function currentAt(model, win) {
    if (model.reveal && typeof model.reveal.getCurrentSlide === 'function') {
      const el = model.reveal.getCurrentSlide();
      const found = model.slides.findIndex((slide) => slide.el === el);
      if (found >= 0) return found;
    }
    const marked = markerAt(model);
    if (marked >= 0) return marked;
    return hashIndex(win.location.hash, model.slides);
  }
  function assignHash(win, value) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        win.removeEventListener('hashchange', finish);
        resolve();
      };
      win.addEventListener('hashchange', finish);
      try { win.location.hash = value; }
      catch { finish(); return; }
      setTimeout(finish, 80);
    });
  }
  async function probeMode(model, win) {
    if (model.slides.length < 2) return null;
    const before = markerAt(model);
    const target = model.slides[before === 0 ? 1 : 0];
    if (!target) return null;
    const previous = win.location.hash;
    const modes = [];
    if (target.el.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(target.el.id)) modes.push('id');
    modes.push('index', 'slash');
    let found = null;
    for (const mode of modes) {
      const next = hashFor(target, mode);
      if (next === win.location.hash) continue;
      await assignHash(win, next);
      const after = markerAt(model);
      if (after === model.slides.indexOf(target) && after !== before) {
        found = mode;
        break;
      }
    }
    if (win.location.hash !== previous) await assignHash(win, previous);
    if (found && markerAt(model) !== before && before >= 0) await assignHash(win, hashFor(model.slides[before], found));
    return found;
  }
  function slideMessage(slide) {
    const message = { forge: 1, type: 'slide', index: slide.index };
    if (slide.key) message.key = slide.key;
    return message;
  }
  function payloadSlide(slide) {
    const item = { index: slide.index, title: slide.title };
    if (slide.key) item.key = slide.key;
    return item;
  }
  function emit(room) {
    const model = room.model;
    if (!model || !model.slides.length || room.hashCheck || room.reloading) return;
    const next = currentAt(model, room.win);
    if (next === model.current) return;
    model.current = next;
    if (next >= 0) room.post(slideMessage(model.slides[next]));
  }
  function go(room, message) {
    const fields = ['index', 'key', 'anchor'].filter((key) => message[key] !== undefined);
    if (fields.length !== 1 || !room.win) return;
    if (room.reloading) {
      room.queued = message;
      return;
    }
    if (!room.model) return;
    const model = room.model;
    if (fields[0] === 'anchor') {
      if (model.kind !== 'page' || typeof message.anchor !== 'string' || message.anchor.length < 1 || message.anchor.length > 512) return;
      const anchor = model.anchors.find((item) => item.id === message.anchor);
      if (anchor) anchor.el.scrollIntoView({ block: 'start', inline: 'nearest' });
      return;
    }
    if (!model.drivable) return;
    let slide = null;
    if (fields[0] === 'key') {
      if (typeof message.key !== 'string' || message.key.length < 1 || message.key.length > 100) return;
      slide = model.slides.find((item) => item.key === message.key) || null;
    } else if (Number.isSafeInteger(message.index) && message.index >= 1 && message.index <= model.slides.length) {
      slide = model.slides[message.index - 1];
    }
    if (!slide) return;
    if (room.hashCheck?.index !== slide.index) cancelHashCheck(room);
    clearPreview(room);
    if (model.reveal) {
      const indices = typeof model.reveal.getIndices === 'function' ? model.reveal.getIndices(slide.el) : null;
      model.reveal.slide(indices && Number.isInteger(indices.h) ? indices.h : slide.index - 1, indices && indices.v || 0);
    } else if (model.hashMode) {
      if (room.win.location.hash !== hashFor(slide, model.hashMode)) navigateHash(room, slide);
    }
    emit(room);
    resumeHighlight(room);
    if (Number.isSafeInteger(message.preview) && message.preview > 0) settlePreview(room, slide, message.preview);
  }
`
