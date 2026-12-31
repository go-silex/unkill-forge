import type { Config } from '../../config'
import type { OutsideEvent } from '../../core/outside-history'
import { time } from '../../dates'
import { nextPage } from './admin-browser'
import { lifecycleLabels } from './document-lifecycle-labels'
import type { DocumentView } from './document-view'

function describe(config: Config, { opened, recipient }: OutsideEvent) {
  const labels = lifecycleLabels(config)
  const name =
    recipient.kind === 'public'
      ? labels.public
      : recipient.kind === 'link'
        ? labels.link(recipient.label)
        : recipient.kind === 'client'
          ? labels.client(recipient.name)
          : labels[recipient.kind](recipient.count)
  return opened ? labels.opened(name) : labels.closed(name)
}

// When the document was opened outside the team and closed again, for a Manager.
export function OutsideHistory({ view, params }: { view: DocumentView; params: URLSearchParams }) {
  const { config, outsideHistory: history, cursors, place } = view
  if (!history) return null
  const labels = lifecycleLabels(config)
  const { events, nextCursor } = history
  return (
    <details class="forge-detail__disclosure" open={!!cursors.sharing}>
      <summary>{labels.outsideHistory}</summary>
      {events.length === 0 ? (
        <p class="forge-empty">{labels.noOutsideHistory}</p>
      ) : (
        // biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree.
        <ol class="forge-versions" role="list">
          {events.map((event) => (
            <li class="forge-version">
              <div>
                <strong>{describe(config, event)}</strong>
                <p class="forge-detail__meta">
                  {time(config, event.at)} ·{' '}
                  {event.by === 'self' ? labels.self : (event.by?.name ?? labels.unnamed)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {events.some(({ recipient }) => recipient.kind === 'group') && <p>{labels.groupUnnamed}</p>}
      {nextPage(place.path, nextCursor, labels.olderSharing, params, 'sharing')}
    </details>
  )
}
