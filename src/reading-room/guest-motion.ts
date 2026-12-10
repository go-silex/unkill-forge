// Browser source inlined into the guest script.
export const guestMotionSource = `
  function stacked(win, from, to) {
    if (!from || from === to) return false;
    const position = win.getComputedStyle(to).position;
    if ((position !== 'absolute' && position !== 'fixed') || win.getComputedStyle(from).position !== position) return false;
    if (!to.offsetParent && win.getComputedStyle(to).display === 'none') return from.parentElement === to.parentElement;
    return from.offsetParent === to.offsetParent && from.offsetTop === to.offsetTop && from.offsetLeft === to.offsetLeft;
  }
  function slideVisual(win, slide) {
    const { display, visibility, opacity, transform } = win.getComputedStyle(slide);
    return [display, visibility, opacity, transform].join('|');
  }
  function navigateHash(room, slide) {
    const { win, model } = room;
    const hash = hashFor(slide, model.hashMode);
    const from = model.slides[model.current < 0 ? currentAt(model, win) : model.current]?.el;
    const to = slide.el;
    if (model.hashMode === 'id' && stacked(win, from, to)) {
      // Changing location.hash would scroll the inactive slide into view. Notify the
      // deck without scrolling; a startup-only route still needs a document load.
      const oldURL = win.location.href;
      win.history.replaceState(win.history.state, '', hash);
      const newURL = win.location.href;
      const visual = slideVisual(win, to);
      const check = { index: slide.index, timer: setTimeout(() => {
        if (room.hashCheck !== check) return;
        room.hashCheck = null;
        if (win.location.hash === hash && markerAt(model) !== slide.index - 1 &&
            slideVisual(win, to) === visual) {
          room.reloading = true;
          win.location.reload();
        } else {
          emit(room);
          resumeHighlight(room);
        }
      }, 200) };
      room.hashCheck = check;
      win.dispatchEvent(new win.HashChangeEvent('hashchange', { oldURL, newURL }));
      return;
    }
    win.location.hash = hash;
  }
  function cancelHashCheck(room) {
    if (!room.hashCheck) return;
    clearTimeout(room.hashCheck.timer);
    room.hashCheck = null;
  }
  function settlePreview(room, slide, token) {
    const { doc, win } = room;
    const preview = { slide, token, frame: 0, observer: null };
    room.preview = preview;
    let changed = 0;
    let firstFrame;
    let until = 0;
    const step = (now) => {
      firstFrame ??= now;
      if (room.preview !== preview || room.doc !== doc) return;
      if (now - firstFrame > 5000) {
        clearPreview(room);
        return;
      }
      if (!room.reloading && !room.hashCheck && currentAt(room.model, win) === slide.index - 1) {
        if (!preview.observer) {
          changed = now;
          preview.observer = new MutationObserver(() => { changed = performance.now(); });
          preview.observer.observe(slide.el, { attributes: true, characterData: true, childList: true, subtree: true });
        }
        for (const animation of doc.getAnimations()) {
          if (animation.playState !== 'running') continue;
          const timing = animation.effect?.getTiming();
          // A short CSS delay can also cue a scripted entrance. It is only a hint:
          // a finished CSS animation must not consume the DOM observation budget.
          if (timing && typeof animation.currentTime === 'number' && animation.playbackRate > 0) {
            const delay = (timing.delay - animation.currentTime) / animation.playbackRate;
            until = Math.max(until, now + Math.min(delay, 750));
          }
          if (!Number.isFinite(animation.effect?.getComputedTiming().endTime) || !animation.playbackRate) animation.pause();
          else animation.finish();
          changed = now;
        }
        if (now >= until && now - changed >= 180) {
          clearPreview(room);
          room.post({ forge: 1, type: 'preview', token });
          return;
        }
      }
      preview.frame = requestAnimationFrame(step);
    };
    preview.frame = requestAnimationFrame(step);
  }
  function clearPreview(room) {
    if (!room.preview) return;
    cancelAnimationFrame(room.preview.frame);
    room.preview.observer?.disconnect();
    room.preview = null;
  }
`
