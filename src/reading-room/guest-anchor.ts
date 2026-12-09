// Browser source inlined into the guest script. No template placeholders.
export const guestAnchorSource = `
  function nodeText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return '';
    let text = '';
    for (const child of node.childNodes) text += nodeText(child);
    return text;
  }
  function textNodes(root) {
    const nodes = [];
    const step = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        nodes.push(node);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      for (const child of node.childNodes) step(child);
    };
    step(root);
    return nodes;
  }
  function flatten(root) {
    const nodes = textNodes(root);
    let collapsed = '';
    const points = [];
    let pending = null;
    for (const node of nodes) {
      const value = node.nodeValue || '';
      for (let i = 0; i < value.length; i++) {
        if (/\\s/.test(value[i])) {
          if (collapsed && !pending) pending = { node, offset: i };
          continue;
        }
        if (pending) {
          collapsed += ' ';
          points.push(pending);
          pending = null;
        }
        collapsed += value[i];
        points.push({ node, offset: i });
      }
    }
    const last = nodes[nodes.length - 1];
    points.push(last ? { node: last, offset: (last.nodeValue || '').length } : { node: root, offset: 0 });
    return { collapsed, points };
  }
  function rangeFrom(doc, map, start, end) {
    const from = map.points[start];
    const to = map.points[end];
    if (!from || !to) return null;
    const range = doc.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    if (collapse(range.toString()) !== map.collapsed.slice(start, end)) return null;
    return range;
  }
  function agrees(context, expected, fromEnd) {
    if (!expected) return false;
    const direct = fromEnd ? context.slice(-expected.length) : context.slice(0, expected.length);
    if (direct === expected) return true;
    const want = collapse(expected);
    if (!want) return true;
    const normalized = collapse(context);
    const probe = fromEnd ? normalized.slice(-want.length) : normalized.slice(0, want.length);
    return probe === want;
  }
  function rangeDesignated(map, range, prefix, suffix) {
    if (!prefix && !suffix) return true;
    const startAt = boundaryIndex(map, range.startContainer, range.startOffset);
    const endAt = boundaryIndex(map, range.endContainer, range.endOffset);
    const before = map.collapsed.slice(0, startAt);
    const after = map.collapsed.slice(endAt);
    return (!prefix || agrees(before, prefix, true)) && (!suffix || agrees(after, suffix, false));
  }
  function findExact(doc, root, exact, prefix, suffix, mode, designRoot) {
    const map = flatten(root);
    const design = flatten(designRoot || root);
    const hits = [];
    let from = 0;
    const hasContext = Boolean(prefix || suffix);
    while (from <= map.collapsed.length) {
      const at = map.collapsed.indexOf(exact, from);
      if (at < 0) break;
      from = at + 1;
      const range = rangeFrom(doc, map, at, at + exact.length);
      if (!range) continue;
      hits.push({ range, designated: rangeDesignated(design, range, prefix, suffix) });
    }
    if (!hits.length) return null;
    if (mode === 'document') {
      if (hasContext) {
        const chosen = hits.filter((hit) => hit.designated);
        return chosen.length === 1 ? chosen[0].range : null;
      }
      return hits.length === 1 ? hits[0].range : null;
    }
    if (hits.length === 1) return !hasContext || hits[0].designated ? hits[0].range : null;
    if (!hasContext) return null;
    const chosen = hits.filter((hit) => hit.designated);
    return chosen.length === 1 ? chosen[0].range : null;
  }
  function ident(id) {
    return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id);
  }
  function idAncestor(el) {
    let node = el.parentElement;
    while (node) {
      if (node.id && ident(node.id)) return node;
      node = node.parentElement;
    }
    return null;
  }
  function nthOfType(el) {
    const tag = el.tagName.toLowerCase();
    const siblings = [...el.parentElement.children].filter((child) => child.tagName === el.tagName);
    return tag + ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')';
  }
  function cssPath(el) {
    const stop = idAncestor(el) || el.ownerDocument.body;
    if (!stop || el === stop) return stop && stop.id ? '#' + stop.id : 'body';
    const parts = [];
    let node = el;
    while (node && node !== stop) {
      parts.push(nthOfType(node));
      node = node.parentElement;
    }
    parts.push(stop.id ? '#' + stop.id : 'body');
    return parts.reverse().join(' > ');
  }
  function matchSimple(doc, selector) {
    let current = null;
    for (const part of selector.split(' > ')) {
      if (part === 'body') {
        current = doc.body;
        continue;
      }
      if (part.charAt(0) === '#') {
        current = walk(doc.body, (el) => el.id === part.slice(1))[0] || null;
        continue;
      }
      const match = /^([a-z0-9]+):nth-of-type\\((\\d+)\\)$/.exec(part);
      if (!match || !current) return null;
      const siblings = [...current.children].filter((child) => child.tagName.toLowerCase() === match[1]);
      current = siblings[Number(match[2]) - 1] || null;
      if (!current) return null;
    }
    return current;
  }
  function findElement(doc, selector, scope) {
    let found = null;
    try { found = doc.querySelector(selector); } catch { found = null; }
    if (!found) found = matchSimple(doc, selector);
    if (!found || !scope) return found;
    return found === scope || scope.contains(found) ? found : null;
  }
  function holder(range) {
    let node = range.commonAncestorContainer;
    if (node && node.nodeType === 3) node = node.parentElement;
    while (node && node.nodeType === 1 && (!node.contains(range.startContainer) || !node.contains(range.endContainer))) {
      node = node.parentElement;
    }
    return node && node.nodeType === 1 ? node : null;
  }
  function boundaryIndex(map, node, offset) {
    if (!node) return 0;
    if (node.nodeType === 3) {
      let near = 0;
      for (let i = 0; i < map.points.length; i++) {
        const point = map.points[i];
        if (point.node === node && point.offset === offset) return i;
        if (point.node === node && point.offset < offset) near = i + 1;
      }
      return Math.min(near, map.collapsed.length);
    }
    if (node.nodeType !== 1) return 0;
    const kids = node.childNodes || [];
    if (offset < 0) offset = 0;
    if (offset > kids.length) offset = kids.length;
    if (offset < kids.length) {
      const child = kids[offset];
      for (let i = 0; i < map.points.length - 1; i++) {
        const point = map.points[i];
        if (point.node === child || (child && child.nodeType === 1 && child.contains(point.node))) return i;
        if (child && child.nodeType === 3 && point.node === child) return i;
      }
    }
    let last = 0;
    for (let i = 0; i < map.points.length - 1; i++) {
      const point = map.points[i];
      if (point.node === node || node.contains(point.node)) last = i + 1;
    }
    return Math.min(last, map.collapsed.length);
  }
  function edgeText(range, before, stop) {
    if (!stop) return '';
    const node = before ? range.startContainer : range.endContainer;
    if (!node || (node !== stop && !stop.contains(node))) return '';
    const map = flatten(stop);
    const at = before
      ? boundaryIndex(map, range.startContainer, range.startOffset)
      : boundaryIndex(map, range.endContainer, range.endOffset);
    return before ? map.collapsed.slice(Math.max(0, at - 32), at) : map.collapsed.slice(at, at + 32);
  }
  function selectionTarget(room, range) {
    const raw = range.toString();
    if (!raw || raw.length > 1000) return null;
    const exact = collapse(raw);
    if (!exact || exact.length > 1000) return null;
    const target = { path: room.shown, quote: { type: 'TextQuoteSelector', exact } };
    const start = range.startContainer;
    const host = start && start.nodeType === 1 ? start : start && start.parentElement;
    const slide = host && room.model.slides.find((item) => item.el.contains(host));
    const stop = slide ? slide.el : room.doc.body;
    const prefix = edgeText(range, true, stop);
    const suffix = edgeText(range, false, stop);
    if (prefix && collapse(prefix)) target.quote.prefix = prefix;
    if (suffix && collapse(suffix)) target.quote.suffix = suffix;
    if (slide) {
      target.slide = { index: slide.index };
      if (slide.key) target.slide.key = slide.key;
    }
    const el = holder(range);
    if (el) target.element = { type: 'CssSelector', value: cssPath(el) };
    return target;
  }
  function isRecord(value) {
    return value !== null && typeof value === 'object';
  }
  function slideAt(model, index) {
    return Number.isSafeInteger(index) && index >= 1 && index <= model.slides.length ? model.slides[index - 1] : null;
  }
  function slideOf(model, el) {
    const hit = el && model.slides.find((item) => item.el === el || item.el.contains(el));
    return hit ? hit.index : undefined;
  }
  function elementRange(doc, el) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    return range;
  }
  function resolveTarget(room, target) {
    if (!isRecord(target)) return { state: 'orphaned' };
    if (typeof target.path === 'string' && target.path !== room.shown) return { state: 'elsewhere' };
    if (target.path === undefined && room.shown !== room.entryPath) return { state: 'elsewhere' };
    const model = room.model;
    const doc = room.doc;
    let scope = doc.body;
    let slide = null;
    const layer = isRecord(target.slide) ? target.slide : null;
    if (layer && model.kind === 'deck') {
      const useKey = model.keyed && typeof layer.key === 'string' && layer.key.length > 0;
      slide = useKey ? model.slides.find((item) => item.key === layer.key) || null : slideAt(model, layer.index);
      if (slide) scope = slide.el;
    }
    const selector = isRecord(target.element) && target.element.type === 'CssSelector' && typeof target.element.value === 'string' ? target.element.value : '';
    const element = selector ? findElement(doc, selector, scope) : null;
    if (element) scope = element;
    const quote = isRecord(target.quote) && typeof target.quote.exact === 'string' ? target.quote : null;
    if (quote) {
      const exact = collapse(quote.exact);
      if (!exact) return { state: 'orphaned' };
      const prefix = typeof quote.prefix === 'string' ? quote.prefix : '';
      const suffix = typeof quote.suffix === 'string' ? quote.suffix : '';
      const designRoot = slide ? slide.el : doc.body;
      let range = findExact(doc, scope, exact, prefix, suffix, 'scope', designRoot);
      if (!range && scope !== doc.body) range = findExact(doc, doc.body, exact, prefix, suffix, 'document', doc.body);
      if (!range) return { state: 'orphaned' };
      const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      return { state: 'anchored', range, index: slideOf(model, host) };
    }
    if (selector) {
      if (!element) return { state: 'orphaned' };
      return { state: 'anchored', range: elementRange(doc, element), index: slideOf(model, element) };
    }
    if (layer) {
      if (!slide) return { state: 'orphaned' };
      return { state: 'anchored', range: elementRange(doc, slide.el), index: slide.index };
    }
    return { state: 'anchored' };
  }
`
