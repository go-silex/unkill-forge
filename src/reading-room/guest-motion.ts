// Deck navigation and preview run against the same document witness. Only the preview may alter motion.
export const guestMotionSource = `
  const activationWindow = 1500;
  const unknownWindow = 2500;
  const previewWindow = 8000;
  const quietWindow = 250;

  function contentInView(win, el, width, height) {
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return false;
    if (style.display !== 'contents') {
      const { top, right, bottom, left } = el.getBoundingClientRect();
      if (right <= 0 || bottom <= 0 || left >= width || top >= height || right <= left || bottom <= top) return false;
      if (style.visibility === 'visible') {
        if (/^(IMG|SVG|CANVAS|VIDEO|IFRAME|OBJECT|EMBED)$/i.test(el.tagName)) return true;
        for (const node of el.childNodes) if (node.nodeType === 3 && /\\S/.test(node.nodeValue)) return true;
      }
    }
    for (const child of el.children) if (contentInView(win, child, width, height)) return true;
    return false;
  }
  function shownSlide(room) {
    const { model, win } = room;
    const explicit = explicitCurrent(model);
    if (explicit >= 0) return explicit;
    // Roots can all occupy the viewport while only the active slide draws its contents.
    let found = -1;
    for (const slide of model.slides) {
      if (!contentInView(win, slide.el, win.innerWidth, win.innerHeight)) continue;
      if (found >= 0) return -1;
      found = slide.index - 1;
    }
    return found;
  }
  function stacked(win, from, to) {
    if (!from || from === to) return false;
    const position = win.getComputedStyle(to).position;
    return (position === 'absolute' || position === 'fixed') && win.getComputedStyle(from).position === position &&
      from.parentElement === to.parentElement && from.offsetParent === to.offsetParent &&
      from.offsetTop === to.offsetTop && from.offsetLeft === to.offsetLeft;
  }
  function nativeHash(win, hash, protect, trip) {
    if (!protect) {
      win.location.hash = hash;
      return;
    }
    // Use real fragment navigation (:target and trusted hashchange), but don't let
    // its anchor scroll translate a stack of overlaid slides out of the viewport.
    const positions = [];
    for (let el = protect.parentElement; el; el = el.parentElement) positions.push([el, el.scrollLeft, el.scrollTop]);
    const restore = () => {
      for (const [el, left, top] of positions) {
        if (el.scrollLeft !== left || el.scrollTop !== top) el.scrollTo({ left, top, behavior: 'instant' });
      }
    };
    const onHash = () => {
      trip.unlisten();
      if (hashValue(win.location.hash) === hashValue(hash)) restore();
    };
    trip.unlisten = () => {
      win.removeEventListener('hashchange', onHash, true);
      trip.unlisten = null;
    };
    win.addEventListener('hashchange', onHash, true);
    win.location.hash = hash;
    restore();
  }
  function stopMotion(room) {
    const trip = room.trip;
    if (!trip) return;
    room.trip = null;
    clearTimeout(trip.timer);
    trip.unlisten?.();
    trip.observer?.disconnect();
  }
  function endMotion(room, trip, ready) {
    if (room.trip !== trip) return;
    stopMotion(room);
    if (!trip.token) return;
    const approval = { token: trip.token, revision: room.revision, index: trip.index };
    const visible = ready && room.paint.reveal(trip.document, approval);
    room.post({ forge: 1, type: visible ? 'preview' : 'preview-unavailable', ...approval });
  }
  function includesEffect(el, target) {
    return el && (el === target || el.contains(target) || target.contains?.(el));
  }
  function onRoute(animation, trip) {
    const target = animation.effect?.target;
    return animation.playState === 'running' && target &&
      (includesEffect(trip.from, target) || includesEffect(trip.to, target));
  }
  function beginMotion(room, slide, token) {
    if (room.trip?.index === slide.index) {
      if (token) room.trip.token = token;
      return;
    }
    const { model, win } = room;
    const observed = shownSlide(room);
    // The old route is only a candidate until it has actually been observed.
    const previous = observed >= 0 ? observed : hashIndex(win.location.hash, model.slides);
    const from = model.slides[previous]?.el;
    stopMotion(room);
    room.paint?.cover();
    const hash = model.hashMode ? hashFor(slide, model.hashMode) : '';
    const routed = hash && hashValue(win.location.hash) !== hashValue(hash);
    const now = performance.now();
    const trip = {
      index: slide.index, token, previous, from, to: slide.el, hash, routed,
      document: room.doc,
      timer: 0, observer: null, phase: 'activate', started: now,
      sourceSince: observed >= 0 ? now : null,
    };
    room.trip = trip;
    if (routed) {
      trip.effects = new Set(room.doc.getAnimations().filter((effect) => onRoute(effect, trip)));
      observeMotion(trip);
    }
    if (model.reveal && observed !== slide.index - 1) revealSlide(model, slide);
    else if (routed) {
      const source = from === slide.el ? model.slides[hashIndex(win.location.hash, model.slides)]?.el : from;
      nativeHash(win, hash, model.hashMode === 'id' && stacked(win, source, slide.el) ? slide.el : null, trip);
    }
    checkMotion(room, trip);
  }
  function observeMotion(trip) {
    trip.observer = new MutationObserver(() => {
      if (trip.phase === 'settle') trip.changed = performance.now();
      else trip.responded = true;
    });
    trip.observer.observe(trip.to, motionObservations);
    observeSource(trip);
  }
  const motionObservations = { attributes: true, characterData: true, childList: true, subtree: true };
  // Text ticks on the already-displayed slide don't prove that it is leaving.
  const sourceObservations = { attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden'], subtree: true };
  function observeSource(trip) {
    if (trip.phase === 'activate' && trip.sourceSince !== null && trip.from && trip.from !== trip.to)
      trip.observer?.observe(trip.from, sourceObservations);
  }
  function checkMotion(room, trip) {
    if (room.trip !== trip || !room.model || room.doc !== trip.document) return;
    const now = performance.now();
    const slide = room.model.slides[trip.index - 1];
    if (!slide || room.documentRevision !== room.revision) return endMotion(room, trip, false);
    if (trip.phase === 'settle') {
      if (room.doc.hidden) trip.hidden = true;
      else {
        if (trip.hidden) {
          trip.hidden = false;
          trip.started = trip.changed = now;
        }
        if (now - trip.started >= previewWindow) return endMotion(room, trip, false);
        finishPreviewMotion(room, trip, now);
        if (now >= trip.hint && now - trip.changed >= quietWindow && shownSlide(room) === trip.index - 1)
          return endMotion(room, trip, !hasOpaqueMotion(room.win, slide.el));
      }
    } else {
      const shown = shownSlide(room);
      if (shown === trip.index - 1) {
        reportSlide(room, shown, !trip.token);
        if (!trip.token) return endMotion(room, trip, true);
        trip.phase = 'settle';
        trip.started = trip.changed = now;
        trip.hint = now;
        if (trip.observer) trip.observer.disconnect();
        observeMotion(trip);
        if (!room.doc.hidden) finishPreviewMotion(room, trip, now);
      } else {
        if (trip.effects && !trip.responded &&
            room.doc.getAnimations().some((effect) => !trip.effects.has(effect) && onRoute(effect, trip))) trip.responded = true;
        if (shown >= 0 && shown === trip.previous) {
          if (trip.sourceSince === null) {
            trip.sourceSince = now;
            observeSource(trip);
          }
        } else trip.sourceSince = null;
        const sourceStillShown = trip.sourceSince !== null && now - trip.sourceSince >= activationWindow;
        if (trip.phase === 'activate' && trip.routed && sourceStillShown && !trip.responded &&
            hashValue(room.win.location.hash) === hashValue(trip.hash)) {
          // A real old slide still occupies the document. An unknown display is
          // not evidence of failure and must never trigger this fallback.
          trip.phase = 'reload';
          trip.unlisten?.();
          trip.observer?.disconnect();
          trip.observer = null;
          trip.timer = setTimeout(() => endMotion(room, trip, false), previewWindow);
          room.win.location.reload();
          return;
        }
        const deadline = trip.responded ? trip.started + previewWindow :
          Math.max(trip.started + unknownWindow, (trip.sourceSince ?? trip.started) + activationWindow);
        if (now >= deadline) return endMotion(room, trip, false);
      }
    }
    trip.timer = setTimeout(() => checkMotion(room, trip), 50);
  }
  function hasOpaqueMotion(win, slide) {
    // Surface pixels and embedded documents can change without DOM/CSS motion.
    // Preserve native playback; do not make a stability claim for their preview.
    for (const media of slide.querySelectorAll('canvas, video, iframe, object, embed')) {
      if (contentInView(win, media, win.innerWidth, win.innerHeight)) {
        let visible = true;
        for (let ancestor = media.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = win.getComputedStyle(ancestor);
          if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') {
            visible = false;
            break;
          }
        }
        if (visible) return true;
      }
    }
    return false;
  }
  async function waitForProbeSlide(win, model, index) {
    const deadline = performance.now() + activationWindow;
    while (shownSlide({ win, model }) !== index) {
      if (performance.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return true;
  }
  function finishPreviewMotion(room, trip, now) {
    for (const animation of room.doc.getAnimations()) {
      if (animation.playState !== 'running') continue;
      const effect = animation.effect;
      if (!animation.playbackRate || !Number.isFinite(effect?.getComputedTiming().endTime)) animation.pause();
      else {
        const time = animation.currentTime;
        if (typeof time === 'number' && animation.playbackRate > 0) {
          const delay = (effect.getTiming().delay - time) / animation.playbackRate;
          trip.hint = Math.max(trip.hint, now + Math.min(delay, 750));
        }
        animation.finish();
      }
      trip.changed = now;
    }
  }
`
