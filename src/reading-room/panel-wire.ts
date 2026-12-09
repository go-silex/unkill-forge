import { readyWire } from './wire'

// Browser source inlined into the hashed comments panel script. Every guest message is an
// untrusted hint (§13): it only changes what the panel shows or prefills.
export const panelWireSource =
  readyWire +
  `
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max;
const position = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const fromGuest = (event, origin, source) => Boolean(source) && event.source === source
  && event.origin === origin && isRecord(event.data) && event.data.forge === 1;
const slideMessage = (m) => m.type === 'slide' && position(m.index, 1000)
  && (m.key === undefined || text(m.key, 100));
const anchoredResults = (m) => {
  if (m.type !== 'anchored' || !Array.isArray(m.results) || m.results.length > 2000) return null;
  const states = ['anchored', 'orphaned', 'elsewhere'];
  const valid = m.results.every((item) => isRecord(item) && text(item.handle, 200)
    && states.includes(item.state) && (item.index === undefined || position(item.index, 1000)));
  return valid ? m.results : null;
};
// A selection becomes add_comment input; the endpoint validates it again as MCP input.
const selectionInput = (target) => {
  if (!isRecord(target) || !isRecord(target.quote) || !text(target.quote.exact, 1000)) return null;
  const input = { type: 'quote', exact: target.quote.exact };
  for (const side of ['prefix', 'suffix']) {
    const value = target.quote[side];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 64) return null;
    input[side] = value;
  }
  if (target.path !== undefined) {
    if (!text(target.path, 512)) return null;
    input.path = target.path;
  }
  if (target.slide !== undefined) {
    const slide = target.slide;
    if (!isRecord(slide) || (slide.key === undefined && slide.index === undefined)) return null;
    if (slide.key !== undefined && !text(slide.key, 100)) return null;
    if (slide.index !== undefined && !position(slide.index, 10000)) return null;
    input.slide = slide.key === undefined ? { index: slide.index } : slide.index === undefined
      ? { key: slide.key } : { key: slide.key, index: slide.index };
  }
  if (target.element !== undefined) {
    const element = target.element;
    if (!isRecord(element) || element.type !== 'CssSelector' || !text(element.value, 1000)) return null;
    input.element = element.value;
  }
  return input;
};
`
