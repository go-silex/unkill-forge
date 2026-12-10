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
    if (trip.token) room.post({
      forge: 1, type: ready ? 'preview' : 'preview-unavailable',
      token: trip.token, revision: room.revision, index: trip.index,
    });
  }
  function isEntrance(animation, el) {
    const target = animation.effect?.target;
    return animation.playState === 'running' && target && (target === el || el.contains(target));
  }
  function currentEntrances(room, el) {
    const found = new Set();
    for (const animation of room.doc.getAnimations()) if (isEntrance(animation, el)) found.add(animation);
    return found;
  }
  function beginMotion(room, slide, token) {
    if (room.trip?.index === slide.index) {
      if (token) room.trip.token = token;
      return;
    }
    const { model, win } = room;
    const observed = shownSlide(room);
    const previous = observed >= 0 ? observed : hashIndex(win.location.hash, model.slides);
    const from = model.slides[previous]?.el;
    stopMotion(room);
    const hash = model.hashMode ? hashFor(slide, model.hashMode) : '';
    const routed = hash && hashValue(win.location.hash) !== hashValue(hash);
    const now = performance.now();
    const trip = {
      index: slide.index, token, previous, hash, routed,
      timer: 0, observer: null, phase: 'activate', started: now,
      sourceSince: observed >= 0 ? now : null,
      effects: routed ? currentEntrances(room, slide.el) : null,
    };
    room.trip = trip;
    if (routed) observeMotion(trip, slide);
    if (observed !== slide.index - 1) {
      if (model.reveal) revealSlide(model, slide);
      else if (routed) nativeHash(win, hash, model.hashMode === 'id' && stacked(win, from, slide.el) ? slide.el : null, trip);
    }
    checkMotion(room, trip);
  }
  function observeMotion(trip, slide) {
    trip.observer = new MutationObserver(() => {
      if (trip.phase === 'settle') trip.changed = performance.now();
      else trip.responded = true;
    });
    trip.observer.observe(slide.el, { attributes: true, characterData: true, childList: true, subtree: true });
  }
  function checkMotion(room, trip) {
    if (room.trip !== trip || !room.model) return;
    const now = performance.now();
    const slide = room.model.slides[trip.index - 1];
    if (!slide) return endMotion(room, trip, false);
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
          return endMotion(room, trip, true);
      }
    } else {
      const shown = shownSlide(room);
      if (shown === trip.index - 1) {
        reportSlide(room, shown);
        if (!trip.token) return endMotion(room, trip, true);
        trip.phase = 'settle';
        trip.started = trip.changed = now;
        trip.hint = now;
        if (!trip.observer) observeMotion(trip, slide);
        if (!room.doc.hidden) finishPreviewMotion(room, trip, now);
      } else {
        if (trip.effects && !trip.responded &&
            room.doc.getAnimations().some((effect) => !trip.effects.has(effect) && isEntrance(effect, slide.el))) trip.responded = true;
        if (shown >= 0 && shown === trip.previous) trip.sourceSince ??= now;
        else trip.sourceSince = null;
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
