// Owns live inventories, delivery proofs and the single queue; the UI supplies only transport and rendering.
export const presenterCohortSource = `const makeCohort = ({ sendLocal, sendRemote, showLocal }) => {
  const intents = makeIntents();
  let local = null, remote = null, linked = false, demand = null, attempt = null;
  let initialRemote = false;
  const retiredLocal = new Set(), retiredRemote = new Set();
  const identity = model => JSON.stringify([model.path, model.revision, model.slides.map(s => [s.index, s.key ?? null, s.title])]);
  const snapshot = m => ({ ...m, identity: identity(m), index: 0, key: undefined, delivery: null });
  const matched = () => local?.liveReady === true && remote?.liveReady === true && local.identity === remote.identity;
  const active = () => Boolean(demand || local?.liveReady !== undefined || remote?.liveReady !== undefined);
  const authority = () => {
    if (!local || local.liveReady !== true) return null;
    if (linked) return matched() ? remote : null;
    if (demand && local.identity !== demand) return null;
    return local;
  };
  const deliver = (frame, model, index, request, kind) => {
    model.delivery = { index, request, kind, confirmed: false };
    frame({ forge: 1, type: 'goto', index, document: model.document, revision: model.revision, request });
  };
  const settle = () => {
    if (!attempt || !local?.delivery || local.delivery.request !== attempt || !local.delivery.confirmed) return;
    if (linked && (!remote?.delivery || remote.delivery.request !== attempt || !remote.delivery.confirmed)) return;
    intents.confirm(attempt);
    attempt = null;
  };
  const flush = () => {
    const source = authority();
    const plan = intents.plan(source && { scope: local.document + ':' + local.revision, drivable: local.drivable && source.drivable,
      length: source.slides.length, index: source.index, legacy: false });
    if (!plan) {
      if (source && source.drivable && local.drivable && linked && attempt && local.delivery?.request === attempt && !remote.delivery)
        deliver(sendRemote, remote, local.delivery.index, attempt, 'intent');
      return false;
    }
    if (!attempt && local.index === plan.index && (!linked || remote.index === plan.index)
      && (!local.delivery || local.delivery.confirmed) && (!linked || !remote.delivery || remote.delivery.confirmed)) {
      intents.confirm(plan.request);
      return true;
    }
    attempt = plan.request;
    deliver(sendLocal, local, plan.index, plan.request, 'intent');
    if (linked) deliver(sendRemote, remote, plan.index, plan.request, 'intent');
    return true;
  };
  const reconcile = () => {
    if (!matched() || !linked || !local.drivable || !remote.drivable || !local.index || !remote.index || attempt) return;
    if (!initialRemote) {
      initialRemote = true;
      if (local.index !== remote.index) deliver(sendRemote, remote, local.index, intents.reserve(), 'mirror');
    } else if (local.index !== remote.index && (!local.delivery || local.delivery.confirmed)) {
      deliver(sendLocal, local, remote.index, intents.reserve(), 'mirror');
    }
  };
  const update = (model, m) => {
    if (!model || model.document !== m.document || model.revision !== m.revision || model.liveReady !== true) return false;
    if (!m.index) { model.liveReady = false; model.delivery = null; return true; }
    if (m.index > model.slides.length) return false;
    const delivery = model.delivery;
    if (m.request && (!delivery || delivery.request !== m.request || delivery.index !== m.index)) return false;
    model.index = m.index;
    model.key = m.key;
    if (m.request && delivery) delivery.confirmed = true;
    return true;
  };
  return {
    active,
    localReady(m) {
      if (m.document && retiredLocal.has(m.document)) return false;
      if (local?.document && local.document !== m.document) retiredLocal.add(local.document);
      if (m.document && local?.document === m.document) return false;
      local = m.liveReady === true ? snapshot(m) : m;
      if (remote?.liveReady === true && remote.revision > local.revision) demand = remote.identity;
      if (local.liveReady === true && demand === local.identity) demand = null;
      flush();
      return true;
    },
    remoteReady(m) {
      if (retiredRemote.has(m.document)) return false;
      if (remote?.document && remote.document !== m.document) retiredRemote.add(remote.document);
      if (remote?.document === m.document) return false;
      remote = snapshot(m);
      initialRemote = false;
      if (!local || m.revision > local.revision) demand = remote.identity;
      flush();
      return true;
    },
    legacyRemote(m) { if (remote?.document) retiredRemote.add(remote.document); remote = m; },
    localPosition(m) {
      if (!update(local, m)) return;
      if (m.index) { if (!linked || (matched() && (!initialRemote || !remote.index || remote.index === local.index))) showLocal(local); settle(); }
      flush();
      reconcile();
    },
    remotePosition(m) {
      if (!m.index && !m.invalidated) return;
      if (!update(remote, m)) return;
      if (m.index) { if (matched() && local.index && (!initialRemote || remote.index === local.index)) showLocal(local); settle(); }
      flush();
      reconcile();
    },
    connect(value) {
      linked = value;
      if (!value) { remote = null; initialRemote = false; settle(); if (authority()?.index) showLocal(local); }
      flush();
    },
    capture(intent, legacyInventory) {
      intents.capture(intent);
      if (active()) { flush(); return null; }
      return intents.plan(legacyInventory, true);
    },
  };
};`
