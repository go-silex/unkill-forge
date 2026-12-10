// Sync only after both live guests have positively reported their native positions.
export const presenterSyncSource = `const prepareAudience = (previous, message) => {
  if (!message.document) return;
  if (previous?.document !== message.document) {
    state.audienceRequest = 0;
    state.syncDocument = null;
  }
  if (message.index && !message.request && (!previous || previous.document !== message.document || !previous.index) && !state.audienceRequest)
    state.syncDocument = message.document;
};
const syncAudience = () => {
  const remote = state.audienceModel;
  if (!remote || state.syncDocument !== remote.document || !remote.index || !state.localIndex || !inventory()) return;
  state.syncDocument = null;
  if (state.audienceRequest || remote.index === state.localIndex) return;
  const request = intents.reserve();
  state.audienceRequest = request;
  link.post({ type: 'goto', index: state.localIndex, document: remote.document, revision: remote.revision, request });
};`
