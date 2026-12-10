// Browser source inlined into the hashed comments panel script. No template placeholders.
// The endpoint enforces §6; the panel mirrors it only to hide controls that would be refused.
export const panelModelSource = `
const accessRank = { reader: 1, editor: 2, manager: 3 };
const may = (viewer, action, comment) => {
  if (!viewer || comment.deleted) return false;
  const own = comment.author.id === viewer.id;
  if (action === 'edit') return own;
  if (action === 'status') return own || accessRank[viewer.access] >= 2;
  if (action === 'delete') return own || accessRank[viewer.access] >= 3;
  return false;
};
// A deleted root keeps its live replies; a reply to any of them joins the same thread.
const replyId = (thread) => {
  if (!thread.deleted) return thread.id;
  const last = thread.replies[thread.replies.length - 1];
  return last ? last.id : null;
};
const wholeArtefact = (target) => !target || (target.path === undefined && target.slide === undefined
  && target.element === undefined && target.quote === undefined);
// Where a thread shows. An unresolved or lost target is never placed at a stored position (§11).
const placementOf = (thread, result, missing) => {
  const target = thread.target;
  if (wholeArtefact(target)) return { kind: 'artefact' };
  if (typeof target.path === 'string' && missing.has(target.path)) return { kind: 'orphaned' };
  if (!result) return { kind: 'pending' };
  if (result.state === 'orphaned') return { kind: 'orphaned' };
  if (result.state === 'elsewhere') return { kind: 'elsewhere', path: target.path || '' };
  return result.index ? { kind: 'slide', index: result.index } : { kind: 'passage' };
};
const arrange = (threads, places, filter, current) => {
  const listed = [];
  const orphaned = [];
  let here = 0;
  const all = threads.length;
  const counts = { open: 0, resolved: 0 };
  for (const thread of threads) {
    const place = places.get(thread.id);
    const onSlide = place.kind === 'slide' && current !== null && place.index === current.index;
    if (onSlide) here += 1;
    if (filter.where !== 'all' && !onSlide) continue;
    counts[thread.status] += 1;
    if (thread.status !== filter.status) continue;
    if (place.kind === 'orphaned') orphaned.push(thread);
    else listed.push(thread);
  }
  return { listed, orphaned, here, all, counts };
};
const slideTarget = (doc, current) => {
  const target = { type: 'slide', index: current.index, path: doc.path };
  if (current.key !== undefined) target.key = current.key;
  return target;
};
`
