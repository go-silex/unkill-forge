// The bridge owns the pending request and paint state of the console's next frame.
export const presenterPreviewSource = `
const presenterPreview = (frame, unavailable, origin) => {
  let token = 0;
  let pending = null;
  let lease = null;
  const reset = () => {
    pending = null;
    lease = null;
    frame.style.opacity = '0';
    // Keep an author's frame-driven entrance running while its slot is offscreen.
    frame.style.position = 'fixed';
    unavailable.hidden = true;
  };
  const request = (message, revision) => {
    lease = null;
    if (revision) {
      pending = { token: ++token, revision, index: message.index };
      message.preview = pending.token;
      message.revision = revision;
    } else {
      pending = null;
      // A scrolling page has no slide activation or motion handshake.
      frame.style.opacity = '';
      frame.style.position = '';
    }
    frame.contentWindow.postMessage(message, origin);
  };
  const accept = (event) => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return false;
    const m = event.data;
    if (m?.forge !== 1) return false;
    if (m.type === 'preview-revoked') {
      if (!lease || m.token !== lease.token || m.revision !== lease.revision || m.index !== lease.index) return false;
      reset();
      return true;
    }
    if (!pending || (m.type !== 'preview' && m.type !== 'preview-unavailable') ||
        m.token !== pending.token || m.revision !== pending.revision || m.index !== pending.index) return false;
    if (m.type === 'preview') lease = pending;
    pending = null;
    frame.style.position = '';
    if (m.type === 'preview') frame.style.opacity = '';
    else unavailable.hidden = false;
    return true;
  };
  return { reset, request, accept };
};
`
