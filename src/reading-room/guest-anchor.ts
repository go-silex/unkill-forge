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
    const normalized = collapse(context);
    const probe = fromEnd ? normalized.slice(-expected.length) : normalized.slice(0, expected.length);
    return probe === expected;
  }
  function findExact(doc, root, exact, prefix, suffix, strict) {
    const map = flatten(root);
    const hits = [];
    let from = 0;
    while (from <= map.collapsed.length) {
      const at = map.collapsed.indexOf(exact, from);
      if (at < 0) break;
      from = at + exact.length;
      const before = map.collapsed.slice(0, at);
      const after = map.collapsed.slice(at + exact.length);
      const prefixHit = Boolean(prefix) && agrees(before, prefix, true);
      const suffixHit = Boolean(suffix) && agrees(after, suffix, false);
      let score = 0;
      if (prefixHit) score += 1;
      if (suffixHit) score += 1;
      const need = (prefix ? 1 : 0) + (suffix ? 1 : 0);
      const range = rangeFrom(doc, map, at, at + exact.length);
      if (range) hits.push({ range, score, need, prefixHit, suffixHit });
    }
    if (!hits.length) return null;
    const pick = (list) => {
      if (!list.length) return null;
      let best = list[0];
      for (const hit of list) if (hit.score > best.score) best = hit;
      return best.range;
    };
    const agreed = hits.filter((hit) => hit.score >= hit.need);
    if (agreed.length) {
      const withContext = agreed.filter((hit) => hit.need > 0);
      return pick(withContext.length ? withContext : agreed);
    }
    if (strict) return null;
    if (prefix || suffix) {
      const bySuffix = hits.filter((hit) => hit.suffixHit);
      if (bySuffix.length) return pick(bySuffix);
      const byPrefix = hits.filter((hit) => hit.prefixHit);
      if (byPrefix.length) return pick(byPrefix);
      return null;
    }
    return hits[0].range;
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
  function edgeText(range, before) {
    const stop = holder(range);
    const node = before ? range.startContainer : range.endContainer;
    const offset = before ? range.startOffset : range.endOffset;
    let raw = '';
    if (node && node.nodeType === 3) {
      raw = before ? (node.nodeValue || '').slice(0, offset) : (node.nodeValue || '').slice(offset);
    }
    let current = node;
    while (current && raw.length < 160) {
      let sibling = before ? current.previousSibling : current.nextSibling;
      const chunks = [];
      while (sibling && raw.length < 160) {
        chunks.push(nodeText(sibling));
        sibling = before ? sibling.previousSibling : sibling.nextSibling;
      }
      raw = before ? chunks.reverse().join('') + raw : raw + chunks.join('');
      if (current === stop) break;
      const parent = current.parentElement;
      if (!parent || (stop && parent !== stop && !stop.contains(parent))) break;
      current = parent;
    }
    const collapsed = raw.replace(/\\s+/g, ' ');
    const text = before ? collapsed.replace(/^\\s+/, '') : collapsed.replace(/\\s+$/, '');
    return before ? text.slice(-32) : text.slice(0, 32);
  }
  function selectionTarget(room, range) {
    const raw = range.toString();
    if (!raw || raw.length > 1000) return null;
    const exact = collapse(raw);
    if (!exact || exact.length > 1000) return null;
    const target = { path: room.shown, quote: { type: 'TextQuoteSelector', exact } };
    const prefix = edgeText(range, true);
    const suffix = edgeText(range, false);
    if (prefix) target.quote.prefix = prefix;
    if (suffix) target.quote.suffix = suffix;
    const start = range.startContainer;
    const host = start && start.nodeType === 1 ? start : start && start.parentElement;
    const slide = host && room.model.slides.find((item) => item.el.contains(host));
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
    const selector = isRecord(target.element) && target.element.type === 'CssSelector' && typeof target.element.value === 'string'
      ? target.element.value
      : '';
    const element = selector ? findElement(doc, selector, scope) : null;
    if (element) scope = element;
    const quote = isRecord(target.quote) && typeof target.quote.exact === 'string' ? target.quote : null;
    if (quote) {
      const exact = collapse(quote.exact);
      if (!exact) return { state: 'orphaned' };
      const prefix = typeof quote.prefix === 'string' ? quote.prefix : '';
      const suffix = typeof quote.suffix === 'string' ? quote.suffix : '';
      let range = findExact(doc, scope, exact, prefix, suffix, scope !== doc.body);
      if (!range && scope !== doc.body) range = findExact(doc, doc.body, exact, prefix, suffix, false);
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
