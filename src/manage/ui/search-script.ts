export const searchScriptSource = "'sha256-CT0jXbc/1z1YnZDsWnj2ckEXKSXO4RcMbvOcYovieZk='"

// The Manage CSP test hashes the exact script emitted in a page. Without it, the
// tray search still submits and its key hint stays hidden.
export const searchScript = `(() => {
  const key = /Mac|iPhone|iPad/.test(navigator.platform) ? '\\u2318K' : 'Ctrl K';
  for (const hint of document.querySelectorAll('[data-forge-search-key]')) {
    hint.textContent = key;
    hint.hidden = false;
  }
  document.addEventListener('keydown', (event) => {
    if ((event.key !== 'k' && event.key !== 'K') || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const field = Array.from(document.querySelectorAll('[data-forge-search]')).find((input) => input.offsetParent !== null);
    if (!field) return;
    event.preventDefault();
    field.focus();
    field.select();
  });
})();`
