// Browser source inlined into the guest script. No template placeholders.
export const guestAnchorQuoteSource = `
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
    return { root, collapsed, points };
  }
  function boundaryIndex(map, node, offset) {
    if (!node || !map.root.contains(node)) return -1;
    const boundary = map.root.ownerDocument.createRange();
    boundary.setStart(node, offset);
    boundary.setEnd(node, offset);
    // The first normalized character not strictly before this DOM boundary.
    // The end-of-text sentinel is not a character.
    let low = 0;
    let high = map.collapsed.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const point = map.points[mid];
      if (boundary.comparePoint(point.node, point.offset) < 0) low = mid + 1;
      else high = mid;
    }
    return low;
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
    if (startAt < 0 || endAt < 0) return false;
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
`
