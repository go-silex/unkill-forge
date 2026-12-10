// Browser source inlined into the guest script. No template placeholders.
export const guestHighlightSource = `
  function ensureStyle(doc) {
    if (doc.getElementById('forge-guest-highlight')) return;
    const style = doc.createElement('style');
    style.id = 'forge-guest-highlight';
    style.textContent = '::highlight(forge-guest){background-color:#ffe08a}[data-forge-highlight]{outline:2px solid #e6a700}';
    (doc.head || doc.body).appendChild(style);
  }
  function clearPaint(room) {
    const view = room.doc.defaultView;
    if (view && view.CSS && view.CSS.highlights) view.CSS.highlights.delete('forge-guest');
    for (const el of walk(room.doc.body, (node) => node.getAttribute('data-forge-highlight') !== null)) {
      el.removeAttribute('data-forge-highlight');
    }
  }
  function paint(room) {
    clearPaint(room);
    const ranges = [...room.highlights.values()];
    if (!ranges.length) return;
    const view = room.doc.defaultView;
    if (view && view.CSS && view.CSS.highlights && typeof view.Highlight === 'function') {
      const highlight = new view.Highlight();
      for (const range of ranges) highlight.add(range);
      view.CSS.highlights.set('forge-guest', highlight);
      ensureStyle(room.doc);
      return;
    }
    for (const range of ranges) {
      const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      if (el) el.setAttribute('data-forge-highlight', '');
    }
    ensureStyle(room.doc);
  }
  function resumeHighlight(room) {
    if (!room.deferredFocus || !room.model || room.hashCheck || room.reloading) return;
    const message = room.deferredFocus;
    room.deferredFocus = null;
    highlight(room, message);
    if (room.highlights.has(message.focus)) return;
    // The target was selectable before navigation. A reloaded slide may still be
    // changing the quote's context as it enters. Resolve against its settled DOM.
    const model = room.model;
    const index = model.current;
    const generation = room.focusGeneration;
    const target = model.slides[index]?.el || room.doc.body;
    const expires = performance.now() + 3000;
    let changed = performance.now();
    const observer = new MutationObserver(() => { changed = performance.now(); });
    observer.observe(target, { attributes: true, characterData: true, childList: true, subtree: true });
    const wait = (now) => {
      if (room.model !== model || model.current !== index || room.focusGeneration !== generation ||
          room.hashCheck || room.reloading || now >= expires) {
        observer.disconnect();
      } else if (now - changed >= 180) {
        observer.disconnect();
        highlight(room, message);
      } else requestAnimationFrame(wait);
    };
    requestAnimationFrame(wait);
  }
  function highlight(room, message) {
    if (!room.model || !Array.isArray(message.anchors) || message.anchors.length > 2000) return;
    const results = [];
    for (const item of message.anchors) {
      if (!item || typeof item.handle !== 'string' || item.handle.length < 1 || item.handle.length > 200) continue;
      let serial = 0;
      try { serial = JSON.stringify(item.target).length; } catch { serial = 4097; }
      if (!isRecord(item.target) || serial > 4096) {
        room.highlights.delete(item.handle);
        results.push({ handle: item.handle, state: 'orphaned' });
        continue;
      }
      const resolved = resolveTarget(room, item.target);
      const result = { handle: item.handle, state: resolved.state };
      if (resolved.state === 'anchored' && resolved.index) result.index = resolved.index;
      results.push(result);
      if (resolved.state === 'anchored' && resolved.range) room.highlights.set(item.handle, resolved.range);
      else room.highlights.delete(item.handle);
    }
    paint(room);
    if (typeof message.focus === 'string') {
      const focus = room.highlights.get(message.focus);
      const node = focus && (focus.startContainer.nodeType === 1 ? focus.startContainer : focus.startContainer.parentElement);
      if (node && node.scrollIntoView) node.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
    room.post({ forge: 1, type: 'anchored', results });
  }
  function clearHighlights(room, message) {
    if (!room.doc) return;
    if (message.handles === undefined) room.highlights.clear();
    else if (!Array.isArray(message.handles) || message.handles.length > 2000) return;
    else for (const handle of message.handles) if (typeof handle === 'string') room.highlights.delete(handle);
    paint(room);
  }
  function postSelection(room) {
    let target = null;
    const selection = room.win.getSelection && room.win.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount) target = selectionTarget(room, selection.getRangeAt(0));
    room.post({ forge: 1, type: 'selection', target });
  }
`
