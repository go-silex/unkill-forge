// An attestation belongs to a Document, not the iframe's persistent WindowProxy.
export const guestPreviewSource = `
  function guestPreview(frame, post) {
    const observed = new WeakSet();
    let document = null;
    let lease = null;
    frame.style.opacity = '0';
    function cover() {
      frame.style.opacity = '0';
      if (!lease) return;
      const outgoing = lease;
      lease = null;
      post({ forge: 1, type: 'preview-revoked', ...outgoing });
    }
    function watch(doc, win, departed, loaded) {
      if (document !== doc) cover();
      document = doc;
      if (observed.has(doc)) return;
      observed.add(doc);
      win.addEventListener('pagehide', () => {
        if (document !== doc) return;
        // Synchronous on the owning iframe element, before the next document paints.
        cover();
        document = null;
        departed(doc);
      }, true);
      win.addEventListener('pageshow', (event) => {
        if (event.persisted && frame.contentDocument === doc) loaded();
      });
    }
    function reveal(doc, approved = null) {
      if (document !== doc || frame.contentDocument !== doc) return false;
      lease = approved;
      frame.style.opacity = '';
      return true;
    }
    return { cover, watch, reveal };
  }
`
