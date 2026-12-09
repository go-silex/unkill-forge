// Browser source inlined into the guest script. No template placeholders.
import { guestAnchorQuoteSource } from './guest-anchor-quote'

export const guestAnchorSource =
  guestAnchorQuoteSource +
  `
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
  function precedesNode(a, b) {
    if (!a || !b || a === b) return false;
    const path = (node) => {
      const out = [];
      for (let cur = node; cur; cur = cur.parentNode) out.push(cur);
      return out.reverse();
    };
    const left = path(a);
    const right = path(b);
    const n = Math.min(left.length, right.length);
    for (let i = 0; i < n; i++) {
      if (left[i] !== right[i]) {
        const parent = left[i].parentNode;
        const kids = parent ? parent.childNodes : [];
        return [...kids].indexOf(left[i]) < [...kids].indexOf(right[i]);
      }
    }
    return left.length < right.length;
  }
  function boundaryIndex(map, node, offset) {
    if (!node) return -1;
    if (node.nodeType === 3) {
      let exact = -1;
      let before = -1;
      for (let i = 0; i < map.points.length - 1; i++) {
        const point = map.points[i];
        if (point.node === node && point.offset === offset) exact = i;
        if (point.node === node ? point.offset < offset : precedesNode(point.node, node)) before = i;
      }
      if (exact >= 0) return exact;
      if (before >= 0) return Math.min(before + 1, map.collapsed.length);
      return -1;
    }
    if (node.nodeType !== 1) return -1;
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
    let last = -1;
    for (let i = 0; i < map.points.length - 1; i++) {
      const point = map.points[i];
      if (point.node === node || node.contains(point.node)) last = i + 1;
    }
    return last < 0 ? -1 : Math.min(last, map.collapsed.length);
  }
  function edgeText(range, before, stop) {
    if (!stop) return '';
    const node = before ? range.startContainer : range.endContainer;
    if (!node || (node !== stop && !stop.contains(node))) return '';
    const map = flatten(stop);
    const at = before
      ? boundaryIndex(map, range.startContainer, range.startOffset)
      : boundaryIndex(map, range.endContainer, range.endOffset);
    if (at < 0) return '';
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
