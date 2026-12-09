// Included in the hashed console and audience scripts (§11 One-machine sync). The channel exists
// only on the manage origin and carries positions and commands, never notes. Messages from the
// other role count only once its `hello` has linked the windows. Browsers throttle the timers of
// hidden windows, so a peer that said it is hidden is lost only by its `bye`.
export const presenterLinkSource = `const presenterLink = (id, role, onState, onMessage) => {
  const channel = new BroadcastChannel('forge-presenter:' + id);
  const peer = role === 'console' ? 'audience' : 'console';
  const opened = Date.now();
  let heard = 0;
  let away = false;
  let gone = false;
  let state = 'waiting';
  const set = (next) => {
    if (next === state) return;
    state = next;
    onState(next);
  };
  const post = (message) => channel.postMessage(Object.assign({}, message, { forge: 1, role }));
  const hello = () => { if (!gone) post({ type: 'hello', hidden: document.visibilityState === 'hidden' }); };
  const beat = () => {
    hello();
    const since = away ? 0 : heard || (role === 'audience' && state === 'waiting' ? opened : 0);
    if (since && Date.now() - since > 6000) {
      heard = 0;
      set('lost');
    }
  };
  channel.onmessage = (event) => {
    const m = event.data;
    if (!m || typeof m !== 'object' || m.forge !== 1 || m.role !== peer) return;
    if (m.type === 'bye') {
      heard = 0;
      set('lost');
    } else if (m.type === 'hello') {
      heard = Date.now();
      away = m.hidden === true;
      if (state === 'linked') return;
      hello();
      set('linked');
    } else if (state === 'linked') onMessage(m);
  };
  beat();
  setInterval(beat, 2000);
  // Unloading fires pagehide before the visibility change: no hello may follow the bye.
  addEventListener('pagehide', () => {
    gone = true;
    post({ type: 'bye' });
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    gone = false;
    beat();
  });
  document.addEventListener('visibilitychange', beat);
  return { post, linked: () => state === 'linked' };
};`
