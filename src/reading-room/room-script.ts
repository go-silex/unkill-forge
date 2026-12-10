import { roomSessionMarker } from './paths'
import { readyWire, slideWire } from './wire'

export const roomScriptSource = "'sha256-9FUz5QZ29jqIk8P0OkomBiiUFsyyFJvSBpJ3m4XKeDA='"

export const roomScript = `(() => {
${readyWire}
${slideWire}
const frame = document.getElementById('forge-room-guest');
const status = document.getElementById('forge-room-status');
const room = document.querySelector('.forge-room');
const retry = document.getElementById('forge-room-retry');
const present = document.getElementById('forge-room-present');
const nav = document.getElementById('forge-room-navigation');
const previous = document.getElementById('forge-room-previous');
const next = document.getElementById('forge-room-next');
const position = document.getElementById('forge-room-position');
const comments = document.getElementById('forge-comments');
const commentsLink = document.getElementById('forge-room-comments-link');
const readOrigin = new URL(frame.src).origin;
let total = 0, current = 0, timer;
const loading = () => {
  clearTimeout(timer);
  status.textContent = status.dataset.loading;
  status.dataset.state = 'loading';
  retry.hidden = true;
  present.hidden = true;
  nav.hidden = true;
  room.removeAttribute('data-deck');
  total = 0;
  current = 0;
  timer = setTimeout(() => {
    status.textContent = status.dataset.unavailable;
    status.dataset.state = 'unavailable';
    retry.hidden = false;
  }, 12000);
};
if (room) {
  loading();
  retry.addEventListener('click', () => { loading(); frame.src = frame.src; });
  commentsLink.addEventListener('click', () => { comments.open = true; });
  const command = delta => {
    if (!current) return;
    const index = Math.max(1, Math.min(total, current + delta));
    if (index !== current) frame.contentWindow.postMessage({ forge: 1, type: 'goto', index }, readOrigin);
  };
  previous.addEventListener('click', () => command(-1));
  next.addEventListener('click', () => command(1));
}
window.addEventListener('message', event => {
  if (ready(event, readOrigin, frame.contentWindow)) {
    status.textContent = status.dataset.ready;
    status.dataset.state = 'ready';
    if (!room) return;
    clearTimeout(timer);
    retry.hidden = true;
    const model = event.data;
    const deck = model.slides.length > 0;
    room.toggleAttribute('data-deck', deck);
    present.hidden = !deck && model.anchors.length === 0;
    total = deck && model.drivable && model.slides.every((item, i) => item.index === i + 1)
      ? model.slides.length : 0;
    current = 0;
    nav.hidden = !total;
    position.textContent = position.dataset.unknown;
    previous.disabled = true;
    next.disabled = true;
  } else if (room && total && slide(event, readOrigin, frame.contentWindow) && event.data.index <= total) {
    current = event.data.index;
    position.textContent = position.dataset.template.replace('{index}', String(current)).replace('{total}', String(total));
    previous.disabled = current === 1;
    next.disabled = current === total;
  }
});
const url = new URL(window.location.href);
url.searchParams.delete('${roomSessionMarker}');
history.replaceState(history.state, '', url);
})();`
