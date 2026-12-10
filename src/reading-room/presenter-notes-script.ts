// Included in the console script; notes never leave the manage document.
export const presenterNotesSource = `
const displayed = () => (link.linked() && state.audience ? state.audience : state.model ? state.model.revision : 0);
const loadNotes = (revision) => {
  if (!text.notes || !revision || state.notes.has(revision)) return;
  state.notes.set(revision, null);
  fetch(text.notes + '?revision=' + revision, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((notes) => {
      state.notes.set(revision, notes);
      render();
    })
    .catch(() => {
      state.notes.delete(revision);
      if (!view['slide-notes'] || revision !== displayed()) return;
      view['slide-notes'].textContent = text.unavailable;
      view['global-notes'].textContent = '';
    });
};
const showNotes = (box, html, empty) => {
  if (html) box.innerHTML = html;
  else box.textContent = empty;
};
const render = () => {
  const list = items();
  const item = state.routeOnly || (state.model && state.model.slides.length && state.attestedRevision !== state.model.revision) ? null : list[state.index - 1];
  view.position.textContent = item
    ? fill(state.model.slides.length ? text.slide : text.section, { index: state.index, total: list.length }) + (item.title ? ' · ' + item.title : '')
    : text.unknown;
  view.hint.hidden = !state.model || drivable();
  const revision = displayed();
  let warning = '';
  if (state.model && revision !== state.model.revision)
    warning = fill(text.revisionMismatch, { preview: state.model.revision, audience: revision });
  loadNotes(revision);
  const notes = state.notes.get(revision);
  if (notes && view['slide-notes']) {
    const note = state.index && state.model && !state.routeOnly && (!state.model.slides.length || state.attestedRevision === revision) ? notes.slides.find((entry) => entry.key === (state.key === undefined ? state.index : state.key)) : null;
    showNotes(view['slide-notes'], note && note.html, text.noSlideNotes);
    showNotes(view['global-notes'], notes.global, text.noGlobalNotes);
    const keys = new Set(list.map((entry, index) => (state.model.keyed ? entry.key : index + 1)));
    if (!warning && state.model && notes.slides.length && (notes.slides.length !== list.length || notes.slides.some((entry) => !keys.has(entry.key))))
      warning = fill(text.mismatch, { slides: list.length, notes: notes.slides.length });
  } else if (view['slide-notes'] && notes === null) {
    // Never leave another revision's notes on screen while this one loads.
    view['slide-notes'].textContent = text.loading;
    view['global-notes'].textContent = '';
  }
  view.warning.textContent = warning;
  view.warning.hidden = !warning;
};`
