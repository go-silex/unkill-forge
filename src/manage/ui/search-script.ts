export const searchScriptSource = "'sha256-tWr9AQEieZhkcdqYe48IpbsuB6h9VhfblK98/n95Nmk='"

// The Manage CSP test hashes the exact script emitted in a page. Without it, the
// tray search still submits and its key hint stays hidden. The shortcut is Cmd+K on
// Apple platforms and Ctrl+K elsewhere; it never takes over a field being edited.
export const searchScript = `(() => {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  for (const hint of document.querySelectorAll('[data-forge-search-key]')) {
    hint.textContent = mac ? '\\u2318K' : 'Ctrl K';
    hint.hidden = false;
    hint.parentElement.setAttribute('data-forge-shortcut', '');
  }
  const editing = 'textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="file"])';
  const shown = (field) => !field.closest('details:not([open])') && (field.checkVisibility ? field.checkVisibility() : field.offsetParent !== null);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || (event.key !== 'k' && event.key !== 'K')) return;
    if (event.altKey || event.shiftKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
    const target = event.target;
    if (target instanceof HTMLElement && !target.hasAttribute('data-forge-search') && (target.isContentEditable || target.matches(editing))) return;
    let field = Array.from(document.querySelectorAll('[data-forge-search]')).find(shown);
    if (!field) {
      const drawer = document.querySelector('details.forge-drawer:not([open])');
      field = drawer && drawer.querySelector('[data-forge-search]');
      if (!field) return;
      drawer.open = true;
      if (!shown(field)) {
        drawer.open = false;
        return;
      }
    }
    field.focus();
    if (document.activeElement !== field) return;
    event.preventDefault();
    field.select();
  });
})();`
