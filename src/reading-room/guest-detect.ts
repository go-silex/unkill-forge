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
    if (mode === 'id' && slide.el.id) return '#' + encodeURIComponent(slide.el.id);
    if (mode === 'slash') return '#/' + slide.index;
    return '#' + slide.index;
  }
  function markerAt(model) {
    return model.slides.findIndex((slide) => markedCurrent(slide.el, model.classes));
  }
  function explicitCurrent(model) {
    if (model.reveal && typeof model.reveal.getCurrentSlide === 'function') {
      const el = model.reveal.getCurrentSlide();
      const found = model.slides.findIndex((slide) => slide.el === el);
      if (found >= 0) return found;
    }
    return markerAt(model);
  }
  function currentAt(model, win) {
    const explicit = explicitCurrent(model);
    return explicit < 0 ? hashIndex(win.location.hash, model.slides) : explicit;
  }
  function assignHash(win, value, protect) {
    return new Promise((resolve) => {
      let settled = false;
      const trip = {};
      const finish = () => {
        if (settled) return;
        settled = true;
        win.removeEventListener('hashchange', finish);
        trip.unlisten?.();
        resolve();
      };
      win.addEventListener('hashchange', finish);
      try { nativeHash(win, value, protect, trip); }
      catch { finish(); return; }
      setTimeout(finish, 80);
    });
  }
  async function probeMode(model, win, presenting) {
    if (model.slides.length < 2) return null;
    const shown = () => presenting ? shownSlide({ model, win }) : markerAt(model);
    const before = shown();
    const target = model.slides[before === 0 ? 1 : 0];
    if (!target) return null;
    const previous = win.location.hash;
    const modes = [];
    if (target.el.id && !/^\\/?\\d+$/.test(target.el.id)) modes.push('id');
    modes.push('index', 'slash');
    let found = null;
    for (const mode of modes) {
      const next = hashFor(target, mode);
      if (hashValue(next) === hashValue(win.location.hash)) continue;
      await assignHash(win, next, presenting && mode === 'id' ? target.el : null);
      const index = target.index - 1;
      if (index !== before && (presenting && before >= 0 ? await waitForProbeSlide(win, model, index) : shown() === index)) {
        found = mode;
        break;
      }
    }
    const source = model.slides[before];
    if (win.location.hash !== previous)
      await assignHash(win, previous, presenting && source ? source.el : null);
    if (found && before >= 0 && shown() !== before) {
      if (!presenting || !await waitForProbeSlide(win, model, before))
        await assignHash(win, hashFor(source, found), presenting && found === 'id' ? source.el : null);
    }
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
    if (!model || !model.slides.length) return;
    if (room.presenting && room.trip) return;
    reportSlide(room, room.presenting ? shownSlide(room) : currentAt(model, room.win));
  }
  function reportSlide(room, next, requested) {
    const model = room.model;
    if (room.presenting && room.documentRevision !== room.revision) return;
    if (next === model.current && !requested) return;
    model.current = next;
    if (next >= 0) room.post(slideMessage(model.slides[next]));
  }
  function revealSlide(model, slide) {
    const indices = typeof model.reveal.getIndices === 'function' ? model.reveal.getIndices(slide.el) : null;
    model.reveal.slide(indices && Number.isInteger(indices.h) ? indices.h : slide.index - 1, indices && indices.v || 0);
  }
  function go(room, message) {
    const fields = ['index', 'key', 'anchor'].filter((key) => message[key] !== undefined);
    if (fields.length !== 1 || !room.model || !room.win) return;
    const model = room.model;
    if (fields[0] === 'anchor') {
      if (model.kind !== 'page' || typeof message.anchor !== 'string' || message.anchor.length < 1 || message.anchor.length > 512) return;
      const anchor = model.anchors.find((item) => item.id === message.anchor);
      if (anchor) {
        anchor.el.scrollIntoView({ block: 'start', inline: 'nearest' });
        if (room.documentRevision === room.revision) room.paint?.reveal(room.doc);
      }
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
    if (room.presenting) {
      const token = message.preview;
      if (room.presenting === 'preview') {
        if (!Number.isSafeInteger(token) || token <= room.preview || message.revision !== room.revision) return;
        room.preview = token;
      } else if (token !== undefined) return;
      beginMotion(room, slide, token);
      return;
    }
    if (model.reveal) revealSlide(model, slide);
    else if (model.hashMode) {
      room.win.location.hash = hashFor(slide, model.hashMode);
    }
    emit(room);
  }
`
