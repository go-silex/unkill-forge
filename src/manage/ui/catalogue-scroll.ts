import { cataloguePlace } from '../../reading-room/catalogue-place'

export const catalogueScrollScriptSource = "'sha256-NPihVT2u6kTeIUA4ens3MzY5M30ouPvXYs4bfg5ZTG0='"

// The Manage CSP test hashes the exact script emitted in a catalogue response.
export const catalogueScrollScript = `(() => {
  const form = document.querySelector('form.forge-catalogue-controls');
  const summary = document.querySelector('.forge-catalogue-summary');
  const viewForm = document.getElementById('forge-catalogue-view');
  let panel = document.querySelector('[data-catalogue-panel]');
  if (!form || !panel || !summary) return;
  const view = panel.dataset.cataloguePanel;
  const disclosure = form.querySelector('.forge-catalogue-filters');
  disclosure.addEventListener('invalid', () => { disclosure.open = true; }, true);
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, (event) => {
    if (!disclosure.contains(event.target)) disclosure.open = false;
  });
  disclosure.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !disclosure.open) return;
    disclosure.open = false;
    disclosure.querySelector('summary').focus();
  });
  // Appended rows share one form but come from different continuation URLs.
  const sourcePages = new WeakMap();
  let pendingFilters;
  let observer;
  let request;
  let timer;
  let generation = 0;
  let wanted = 0;
  const restore = () => {
    if (!wanted) return;
    scrollTo(0, wanted);
    if (scrollY > wanted - 2) wanted = 0;
  };
  const number = new Intl.NumberFormat(document.documentElement.lang || undefined);
  const itemLink = (item) => item?.querySelector('a[href]');
  const cancel = () => {
    generation++;
    wanted = 0;
    clearTimeout(timer);
    request?.abort();
    observer?.disconnect();
    panel.querySelector('[data-catalogue-results]')?.removeAttribute('aria-busy');
  };
  const fetchPage = async (url, signal) => {
    const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'manual', signal });
    if (!response.ok || response.redirected || !/^text\\/html(?:;|$)/i.test(response.headers.get('Content-Type') || '')) throw new Error();
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  };
  const watch = () => {
    const results = panel.querySelector('[data-catalogue-results]');
    const link = panel.querySelector('.forge-page-link');
    if (!results || !link || !('IntersectionObserver' in window)) return;
    const selector = view === 'list' ? '.forge-table tbody' : '.forge-gallery';
    const shown = new Map(Array.from(results.querySelectorAll('[data-artefact-id]'), (item) => [item.dataset.artefactId, item]));
    let busy = false;
    const watchedGeneration = generation;
    observer = new IntersectionObserver(async (entries) => {
      if (watchedGeneration !== generation || !entries.at(-1)?.isIntersecting || busy) return;
      busy = true;
      observer.unobserve(link);
      results.setAttribute('aria-busy', 'true');
      const next = link.href;
      const current = generation;
      const controller = new AbortController();
      request = controller;
      try {
        const page = await fetchPage(next, controller.signal);
        if (current !== generation) return;
        const incoming = page.querySelector('[data-catalogue-feed]');
        const content = incoming?.querySelector('[data-catalogue-results]');
        if (!content || incoming.dataset.catalogueFeed !== view) throw new Error();
        const continuation = incoming.querySelector('.forge-page-link')?.getAttribute('href');
        if (continuation && new URL(continuation, next).href === next) throw new Error();
        const source = content.querySelector(selector);
        const target = results.querySelector(selector);
        let firstAppended;
        if (!target) results.replaceChildren(...content.childNodes);
        if (source) {
          for (const item of Array.from(source.children)) {
            const id = item.dataset.artefactId;
            const previous = shown.get(id);
            if (previous) {
              const focused = previous.contains(document.activeElement);
              previous.replaceWith(item);
              if (focused) itemLink(item)?.focus({ preventScroll: true });
            } else {
              target?.append(item);
              firstAppended ??= item;
            }
            sourcePages.set(item, next);
            shown.set(id, item);
          }
        }
        restore();
        const count = document.querySelector('[data-catalogue-count]');
        if (count) count.textContent = number.format(shown.size);
        if (document.activeElement === link) {
          if (firstAppended) itemLink(firstAppended)?.focus({ preventScroll: true });
          else if (!continuation) (itemLink(results.querySelector(selector)?.lastElementChild) ?? results).focus({ preventScroll: true });
        }
        if (continuation) {
          link.href = new URL(continuation, next).href;
          observer.observe(link);
        } else link.parentElement.remove();
      } catch {
        if (current === generation) location.assign(next);
      } finally {
        results.removeAttribute('aria-busy');
        busy = false;
      }
    }, { rootMargin: '0px 0px 300px' });
    observer.observe(link);
  };
  const filterUrl = () => {
    if (form.matches(':invalid')) return;
    const url = new URL(form.action, location.href);
    url.search = '';
    for (const [name, value] of new FormData(form)) {
      // A group is an opaque reference, whose spaces count.
      const kept = name === 'group' ? value : value.trim();
      if (kept) url.searchParams.append(name, kept);
    }
    return url;
  };
  const update = (delay) => {
    cancel();
    const url = filterUrl();
    pendingFilters = url;
    if (!url) return;
    const returnUrl = new URL(url);
    returnUrl.searchParams.delete('view');
    viewForm.elements.return.value = returnUrl.pathname + returnUrl.search;
    const current = generation;
    timer = setTimeout(async () => {
      const controller = new AbortController();
      request = controller;
      try {
        const fetchUrl = new URL(url);
        fetchUrl.searchParams.set('view', view);
        const page = await fetchPage(fetchUrl.href, controller.signal);
        if (current !== generation) return;
        const incoming = page.querySelector('[data-catalogue-panel]');
        const incomingSummary = page.querySelector('.forge-catalogue-summary');
        const incomingViewForm = page.getElementById('forge-catalogue-view');
        const incomingForm = page.querySelector('form.forge-catalogue-controls');
        const fields = (element) => Array.from(element.querySelectorAll('input:not([type="hidden"]), select'), (field) => field.tagName + ':' + field.name).join('|');
        // The way back to all folders, the title and the sidebar follow the filters.
        const placed = 'main > p > .forge-page-link, .forge-title, .forge-nav';
        const headings = document.querySelectorAll(placed);
        const incomingHeadings = page.querySelectorAll(placed);
        if (!incoming || !incomingSummary || !incomingForm || fields(form) !== fields(incomingForm) || headings.length !== incomingHeadings.length) throw new Error();
        if (url.pathname + url.search !== location.pathname + location.search) history.pushState(null, '', url.pathname + url.search);
        const selects = form.querySelectorAll('select');
        const incomingSelects = incomingForm.querySelectorAll('select');
        selects.forEach((select, index) => {
          const fresh = incomingSelects[index];
          if (select.innerHTML !== fresh.innerHTML) {
            const value = fresh.value;
            select.replaceChildren(...fresh.childNodes);
            select.value = value;
          }
        });
        const filters = disclosure?.querySelector('summary');
        const freshFilters = incomingForm.querySelector('.forge-catalogue-filters > summary');
        if (filters && freshFilters) filters.replaceChildren(...freshFilters.childNodes);
        const clear = summary.querySelector(':scope > a');
        const incomingClear = incomingSummary.querySelector(':scope > a');
        if (clear && incomingClear) {
          clear.href = incomingClear.href;
          clear.textContent = incomingClear.textContent;
        } else if (clear) clear.remove();
        else if (incomingClear) summary.prepend(incomingClear);
        viewForm.elements.return.value = incomingViewForm.elements.return.value;
        // Unchanged parts stay, so typing a search never takes the focus from the sidebar.
        document.title = page.title;
        headings.forEach((heading, index) => {
          if (!heading.isEqualNode(incomingHeadings[index])) heading.replaceWith(incomingHeadings[index]);
        });
        panel.replaceWith(incoming);
        panel = incoming;
        pendingFilters = undefined;
        const count = summary.querySelector('[data-catalogue-count]');
        const incomingCount = incomingSummary.querySelector('[data-catalogue-count]');
        if (count && incomingCount) count.textContent = incomingCount.textContent;
        else if (incomingCount) summary.querySelector('.forge-catalogue-display').before(incomingCount.parentElement);
        else count?.parentElement.remove();
        watch();
      } catch {
        if (current === generation) location.assign(url.href);
      }
    }, delay);
  };
  form.addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLSelectElement) && event.target.type !== 'checkbox') return;
    if (!form.reportValidity()) {
      if (event.target.type === 'checkbox') event.target.checked = !event.target.checked;
      return;
    }
    update(0);
  });
  form.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && (event.target.name === 'q' || event.target.name === 'tag')) {
      if (event.isComposing) { cancel(); return; }
      update(300);
    }
  });
  form.addEventListener('compositionend', (event) => {
    if (event.target instanceof HTMLInputElement && (event.target.name === 'q' || event.target.name === 'tag')) update(300);
  });
  form.addEventListener('submit', cancel);
  document.addEventListener('submit', (event) => {
    if (event.target === viewForm) cancel();
    if (event.target.id === 'forge-favourite-form') {
      cancel();
      const source = sourcePages.get(event.submitter?.closest('[data-artefact-id]'));
      if (pendingFilters) {
        pendingFilters.searchParams.set('view', view);
        event.target.elements.query.value = pendingFilters.searchParams.toString();
      } else if (source) {
        event.target.elements.query.value = new URL(source).searchParams.toString();
      }
    }
  });
  window.addEventListener('popstate', () => { cancel(); location.reload(); });
  watch();
  // Filters now apply on change. The hidden button still submits the form on Enter.
  form.querySelector(':scope > button').hidden = true;
  // A browser that denies storage throws here, and only loses the way back.
  // Coming back from a document returns to the same place, loading again the rows appended before.
  const here = () => location.pathname + location.search;
  const place = JSON.parse(sessionStorage.getItem('${cataloguePlace}') || 'null');
  if (place && place.url === here() && (place.returning || performance.getEntriesByType('navigation')[0]?.type === 'back_forward')) {
    wanted = place.scroll;
    sessionStorage.setItem('${cataloguePlace}', JSON.stringify({ url: place.url, scroll: place.scroll }));
  }
  for (const type of ['wheel', 'pointerdown', 'keydown']) addEventListener(type, () => { wanted = 0; }, { passive: true });
  document.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !event.target.closest('a[href]')) return;
    sessionStorage.setItem('${cataloguePlace}', JSON.stringify({ url: here(), scroll: scrollY }));
  });
  restore();
})();`
