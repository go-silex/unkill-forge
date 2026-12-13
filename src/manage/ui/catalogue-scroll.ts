export const catalogueScrollScriptSource = "'sha256-CpAd7pwvqzJ4Q3Q9fqCNjZLRMVpMpLic3qnqyTV5We4='"

// The Manage CSP test hashes the exact script emitted in a catalogue response.
export const catalogueScrollScript = `(() => {
  const form = document.querySelector('form.forge-catalogue-controls');
  let feed = document.querySelector('[data-catalogue-feed]');
  if (!form) return;
  const summary = document.querySelector('.forge-catalogue-summary');
  let observer;
  let request;
  let timer;
  let generation = 0;
  const number = new Intl.NumberFormat(document.documentElement.lang || undefined);
  const itemLink = (item) => item?.querySelector('a[href]');
  const cancel = () => {
    generation++;
    clearTimeout(timer);
    request?.abort();
    observer?.disconnect();
    feed?.querySelector('[data-catalogue-results]')?.removeAttribute('aria-busy');
  };
  const fetchPage = async (url, signal) => {
    const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'manual', signal });
    if (!response.ok || response.redirected || !/^text\\/html(?:;|$)/i.test(response.headers.get('Content-Type') || '')) throw new Error();
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  };
  const watch = () => {
    const results = feed.querySelector('[data-catalogue-results]');
    const link = feed.querySelector('.forge-page-link');
    if (!results || !link || !('IntersectionObserver' in window)) return;
    const selector = feed.dataset.catalogueFeed === 'list' ? '.forge-table tbody' : '.forge-gallery';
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
        if (!content || incoming.dataset.catalogueFeed !== feed.dataset.catalogueFeed) throw new Error();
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
            shown.set(id, item);
          }
        }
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
    if (!form.checkValidity()) return;
    const url = new URL(form.action, location.href);
    url.search = '';
    for (const [name, value] of new FormData(form)) {
      if (typeof value === 'string' && value.trim()) url.searchParams.append(name, value.trim());
    }
    return url;
  };
  const update = (delay) => {
    cancel();
    const url = filterUrl();
    if (!url) return;
    const viewReturn = summary?.querySelector('input[name="return"]');
    const returnUrl = new URL(url);
    returnUrl.searchParams.delete('view');
    if (viewReturn) viewReturn.value = returnUrl.pathname + returnUrl.search;
    const current = generation;
    timer = setTimeout(async () => {
      if (!feed) return location.assign(url.href);
      const controller = new AbortController();
      request = controller;
      try {
        const fetchUrl = new URL(url);
        fetchUrl.searchParams.set('view', feed.dataset.catalogueFeed);
        const page = await fetchPage(fetchUrl.href, controller.signal);
        if (current !== generation) return;
        const incoming = page.querySelector('[data-catalogue-feed]');
        const incomingSummary = page.querySelector('.forge-catalogue-summary');
        const incomingForm = page.querySelector('form.forge-catalogue-controls');
        const fields = (element) => Array.from(element.querySelectorAll('input:not([type="hidden"]), select'), (field) => field.tagName + ':' + field.name).join('|');
        if (!incoming || !incomingSummary || !summary || !incomingForm || fields(form) !== fields(incomingForm)) throw new Error();
        const count = summary.querySelector('[data-catalogue-count]');
        const incomingCount = incomingSummary.querySelector('[data-catalogue-count]');
        if (!count || !incomingCount) throw new Error();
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
        const clear = summary.querySelector(':scope > a');
        const incomingClear = incomingSummary.querySelector(':scope > a');
        if (clear && incomingClear) {
          clear.href = incomingClear.href;
          clear.textContent = incomingClear.textContent;
        } else if (clear) clear.remove();
        else if (incomingClear) summary.prepend(incomingClear);
        const returnField = summary.querySelector('input[name="return"]');
        const incomingReturn = incomingSummary.querySelector('input[name="return"]');
        if (returnField && incomingReturn) returnField.value = incomingReturn.value;
        feed.replaceWith(incoming);
        feed = incoming;
        count.textContent = incomingCount.textContent;
        watch();
      } catch {
        if (current === generation) location.assign(url.href);
      }
    }, delay);
  };
  form.addEventListener('change', (event) => {
    if (event.target instanceof HTMLSelectElement) update(0);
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
    if (event.target === summary?.querySelector('form.forge-catalogue-views')) cancel();
  });
  window.addEventListener('popstate', () => { cancel(); location.reload(); });
  if (feed) watch();
})();`
