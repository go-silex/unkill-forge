import type { Config } from '../../config'
import type { takeUiFlash } from '../../core/ui-flash'
import { messages } from '../../i18n'
import { CopyField } from './copy'

// A one-use notice. Its page also runs `copyScript`.
export function FlashNotice({
  config,
  notice: { message, secret },
}: {
  config: Config
  notice: NonNullable<Awaited<ReturnType<typeof takeUiFlash>>>
}) {
  const t = messages(config)
  return (
    <aside
      class="forge-notice"
      role="status"
      aria-label={t.notice}
      data-secret-flash={secret === undefined ? undefined : ''}
    >
      <p>{message}</p>
      {secret !== undefined && <CopyField value={secret} labels={t} flash />}
    </aside>
  )
}
