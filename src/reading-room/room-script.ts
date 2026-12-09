import { roomSessionMarker } from './paths'
import { readyWire } from './wire'

export const roomScriptSource = "'sha256-PcvS0zYsbV6tXwqFrvgt4HQmc31C2YxeSoWJPX4WTt0='"

export const roomScript = `(() => {
${readyWire}
const frame = document.getElementById('forge-room-guest');
const status = document.getElementById('forge-room-status');
const readOrigin = new URL(frame.src).origin;
window.addEventListener('message', event => {
  if (!ready(event, readOrigin, frame.contentWindow)) return;
  status.textContent = status.dataset.ready;
  status.dataset.state = 'ready';
});
const url = new URL(window.location.href);
url.searchParams.delete('${roomSessionMarker}');
history.replaceState(history.state, '', url);
})();`
