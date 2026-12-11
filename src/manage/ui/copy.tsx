import type { CopyLabels } from '../../i18n'

type ShareSource = { path: string; artefactId: string; unavailable: string }

function CopyButton({ labels, share }: { labels: CopyLabels; share?: ShareSource }) {
  return (
    <button
      class="forge-button"
      type="button"
      data-copy=""
      data-copied={labels.copied}
      data-failed={labels.copyFailed}
      data-copy-share={share?.path}
      data-artefact-id={share?.artefactId}
      data-unavailable={share?.unavailable}
      hidden
    >
      {labels.copy}
    </button>
  )
}

export function CopyField({
  value,
  labels,
  block,
  flash,
}: {
  value: string
  labels: CopyLabels
  block?: boolean
  flash?: boolean
}) {
  const code = <code>{value}</code>
  if (flash)
    return (
      <p class="forge-secret">
        {code}
        <CopyButton labels={labels} />
      </p>
    )
  return (
    <div class={block ? 'forge-copy forge-copy--block' : 'forge-copy'}>
      {block ? <pre>{code}</pre> : code}
      <CopyButton labels={labels} />
    </div>
  )
}

export function ShareLinkCopy({ labels, ...share }: ShareSource & { labels: CopyLabels }) {
  return (
    <div class="forge-copy">
      <code hidden />
      <CopyButton labels={labels} share={share} />
      <span role="status" />
    </div>
  )
}

export const copyScript = `(() => {
  let currentCopy;

  function selectAndCopy(source) {
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(source);
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      if (!document.execCommand("copy")) return false;
      selection.removeAllRanges();
      return true;
    } catch {
      return false;
    }
  }

  async function copyVisible(source, signal) {
    try {
      await navigator.clipboard.writeText(source.textContent);
      return true;
    } catch {
      return !signal.aborted && selectAndCopy(source);
    }
  }

  async function fetchShare(button, signal) {
    try {
      const response = await fetch(button.dataset.copyShare, {
        method: "POST",
        mode: "same-origin",
        redirect: "error",
        body: new URLSearchParams({ artefactId: button.dataset.artefactId }),
        signal
      });
      if (!response.ok) return null;
      const { url } = await response.json();
      return typeof url === "string" && url ? url : null;
    } catch {
      return null;
    }
  }

  async function copyPending(pending, signal) {
    if (!navigator.clipboard?.write || typeof ClipboardItem !== "function") return false;
    const mime = "text/plain";
    const data = pending.then((url) => {
      if (signal.aborted || url === null) throw new Error("Share link unavailable");
      return new Blob([url], { type: mime });
    });
    // The browser may reject the write without consuming the promised representation.
    void data.catch(() => {});
    try {
      // Start the write in the click, not after the network round trip.
      await navigator.clipboard.write([new ClipboardItem({ [mime]: data })]);
      return true;
    } catch {
      return false;
    }
  }

  function clearShare(button) {
    const source = button.previousElementSibling;
    source.textContent = "";
    source.hidden = true;
    button.nextElementSibling.textContent = "";
    button.removeAttribute("aria-disabled");
  }

  async function copyShare(button, source, signal) {
    const status = button.nextElementSibling;
    clearShare(button);
    button.setAttribute("aria-disabled", "true");
    signal.addEventListener("abort", () => button.removeAttribute("aria-disabled"), { once: true });
    const pending = fetchShare(button, signal);
    const copied = await copyPending(pending, signal);
    const url = await pending;
    if (signal.aborted) return;
    if (url === null) status.textContent = button.dataset.unavailable;
    else if (copied) status.textContent = button.dataset.copied;
    else {
      source.textContent = url;
      source.hidden = false;
      status.textContent = button.dataset.failed;
    }
    button.removeAttribute("aria-disabled");
  }

  document.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-copy]");
    if (!button || button.hasAttribute("aria-disabled")) return;
    // A slower, superseded request must not overwrite the latest clipboard choice.
    currentCopy?.abort();
    const copy = new AbortController();
    currentCopy = copy;
    const source = button.previousElementSibling;
    if (button.dataset.copyShare) await copyShare(button, source, copy.signal);
    else {
      const copied = await copyVisible(source, copy.signal);
      if (!copy.signal.aborted) button.textContent = copied ? button.dataset.copied : button.dataset.failed;
    }
    if (currentCopy === copy) currentCopy = undefined;
  });
  addEventListener("pagehide", () => {
    currentCopy?.abort();
    currentCopy = undefined;
    document.querySelectorAll("button[data-copy-share]").forEach(clearShare);
  });
  addEventListener("pageshow", (e) => {
    if (e.persisted) document.querySelector("[data-secret-flash]")?.remove();
  });
  document.querySelectorAll("button[data-copy]").forEach((button) => { button.hidden = false; });
})();`
export const copyScriptSource = "'sha256-SkYJNqY49dO0OPVm7mxWv80WBuP/8WlLp9zv6Quf7Uo='"
