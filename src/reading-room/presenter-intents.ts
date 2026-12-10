// Browser source shared by every presenter input route. It consumes an inventory, never a DOM frame.
export const presenterIntentsSource = `const makeIntents = () => {
  const pending = [];
  let sequence = 0;
  let attempted = null;
  const target = (intent, index, length) => {
    if (intent === 'first') return 1;
    if (intent === 'last') return length;
    return Math.max(1, Math.min(length, index + intent));
  };
  const reserve = () => ++sequence;
  return {
    capture(intent) {
      // An absolute intent supersedes earlier steps regardless of the eventual inventory.
      if (intent === 'first' || intent === 'last') pending.length = 0;
      pending.push({ intent });
    },
    plan(inventory, direct = false) {
      if (!pending.length || !inventory?.drivable || !inventory.length) return null;
      const { scope, length, legacy } = inventory;
      const latest = pending[pending.length - 1];
      if (legacy) {
        // Keep v2.20 input synchronous. Deferred intents are never replayed into legacy decks.
        if (!direct) return null;
        pending.length = 0;
        attempted = null;
        return { request: reserve(), index: target(latest.intent, inventory.index, length) };
      }
      const sameScope = attempted?.scope === scope;
      if (sameScope && attempted.tail === latest) return null;
      const base = sameScope ? attempted.base : inventory.index;
      let index = base;
      for (const { intent } of pending) {
        if (typeof intent === 'number' && !index) return null;
        index = target(intent, index, length);
      }
      if (sameScope && attempted.index === index) {
        attempted.tail = latest;
        return null;
      }
      const request = reserve();
      attempted = { scope, request, base, index, tail: latest };
      return { request, index };
    },
    confirm(request) {
      if (attempted?.request !== request) return;
      const count = pending.indexOf(attempted.tail) + 1;
      if (count) pending.splice(0, count);
      attempted = null;
    },
    reserve,
  };
};`
