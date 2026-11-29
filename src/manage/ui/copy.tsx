import type { CopyLabels } from '../../i18n'

function CopyButton({ labels }: { labels: CopyLabels }) {
  return (
    <button
      class="forge-button"
      type="button"
      data-copy=""
      data-copied={labels.copied}
      data-failed={labels.copyFailed}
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

export const copyScript =
  'document.addEventListener("click",async(e)=>{const b=e.target.closest("button[data-copy]");if(!b)return;try{await navigator.clipboard.writeText(b.previousElementSibling.textContent);b.textContent=b.dataset.copied}catch{b.textContent=b.dataset.failed}});addEventListener("pageshow",(e)=>{if(e.persisted)document.querySelector("[data-secret-flash]")?.remove()});document.querySelectorAll("button[data-copy]").forEach((b)=>{b.hidden=false});'
export const copyScriptSource = "'sha256-gKtKyAGgpJlKo+7uRRmAq5ws0oWd85H3QGIE/Wvp3Gc='"
