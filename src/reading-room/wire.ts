// Included in the hashed room scripts. The room handles `ready`; the presenter also handles
// `slide`. A read-origin artefact can drive its guest.
export const readyWire = String.raw`const ready = (event, origin, source) => {
  if (!source || event.source !== source || event.origin !== origin) return false;
  const m = event.data;
  const text = (value, max) => typeof value === 'string' && value.length <= max;
  const index = n => Number.isSafeInteger(n) && n > 0 && n <= 1000;
  const list = (value, item) => Array.isArray(value) && value.length <= 1000 && value.every(item);
  return m !== null && typeof m === 'object' && m.forge === 1 && m.type === 'ready'
    && typeof m.path === 'string' && /^.{1,512}$/su.test(m.path) && !/^\//.test(m.path)
    && !/(^|\/)\.|[\\\p{Cc}]|\/\/|\/$/u.test(m.path)
    && Number.isSafeInteger(m.revision) && m.revision > 0
    && typeof m.drivable === 'boolean' && typeof m.keyed === 'boolean'
    && list(m.slides, item => item && index(item.index) && text(item.title, 200)
      && (item.key === undefined || (item.key && text(item.key, 100))))
    && list(m.anchors, item => item && item.id && text(item.id, 512) && text(item.title, 200));
};`

export const slideWire = `const slide = (event, origin, source) => {
  if (!source || event.source !== source || event.origin !== origin) return false;
  const m = event.data;
  return m !== null && typeof m === 'object' && m.forge === 1 && m.type === 'slide'
    && Number.isSafeInteger(m.index) && m.index > 0 && m.index <= 1000
    && (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100));
};`

export const liveReadyWire = `const liveReady = (event, origin, source) => {
  if (!ready(event, origin, source)) return false;
  const m = event.data;
  return m.liveReady === undefined ? m.document === undefined
    : m.liveReady === false ? m.document === undefined && !m.drivable
    : m.liveReady === true && typeof m.document === 'string' && /^[0-9a-f]{32}$/.test(m.document);
};`

// A scoped position is authoritative only for the document and canonical revision that sent it.
export const liveWire = `const livePosition = (event, origin, source, model) => {
  if (!source || event.source !== source || event.origin !== origin || !model || model.liveReady !== true || model.invalidated || !model.document) return false;
  const m = event.data;
  return m !== null && typeof m === 'object' && m.forge === 1 && m.type === 'live-position'
    && m.document === model.document && m.revision === model.revision
    && Number.isSafeInteger(m.request) && m.request >= 0
    && Number.isSafeInteger(m.index) && m.index >= 0 && m.index <= model.slides.length
    && (m.key === undefined || (typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 100));
};`
