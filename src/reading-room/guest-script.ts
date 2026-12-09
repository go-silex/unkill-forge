export const guestScriptSource = "'sha256-DDKqvbnZtcZNWVzZ7BzIG4vFU3BE/NAfdD9o/fZycvE='"

export const guestScript = `(() => {
  if (window.parent === window) return;
  const root = document.getElementById('forge-guest');
  const frame = document.getElementById('forge-guest-frame').content.firstElementChild;
  const expected = frame.src;
  frame.addEventListener('load', () => {
    try {
      if (frame.contentWindow.location.href !== expected) return;
    } catch {
      return;
    }
    window.parent.postMessage({
      forge: 1,
      type: 'ready',
      path: root.dataset.path,
      revision: Number(root.dataset.revision),
      slides: [],
      anchors: [],
      drivable: false,
      keyed: false,
    }, root.dataset.manageOrigin);
  });
  root.replaceChildren(frame);
})();`
