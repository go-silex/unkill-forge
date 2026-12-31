import { messages } from '../../i18n'
import { lifecycleLabels } from './document-lifecycle-labels'
import type { DocumentPlace } from './document-place'
import type { DocumentView } from './document-view'
import { Action, Notice } from './page'

function BringBack({ config, artefact, place }: DocumentView) {
  return (
    <Action
      action="unarchive"
      label={lifecycleLabels(config).unarchive}
      fields={{ artefactId: artefact.id }}
      path={place.action}
    />
  )
}

// Above the document, whichever panel is open.
export function ArchivedNotice({ view, place }: { view: DocumentView; place: DocumentPlace }) {
  const { config, artefact } = view
  if (artefact.archivedAt === undefined) return null
  return (
    <Notice config={config} tone="info">
      <p>{lifecycleLabels(config).archivedNotice}</p>
      {artefact.access === 'manager' && <BringBack {...view} place={place} />}
    </Notice>
  )
}

// Beside deletion, for a Manager. The confirmation names who still reads from outside.
export function ArchiveSettings(view: DocumentView) {
  const { config, artefact, readers, place } = view
  const labels = lifecycleLabels(config)
  const kept = labels.keepAccess
  const archived = artefact.archivedAt !== undefined
  return (
    <section class="forge-panel-card">
      <h3>{labels.archive}</h3>
      {archived && <p>{labels.archivedHelp}</p>}
      <p>{labels.archiveHelp}</p>
      {archived ? (
        <BringBack {...view} />
      ) : (
        <Action
          action="archive"
          label={labels.archive}
          fields={{ artefactId: artefact.id }}
          path={place.action}
          sheet={{
            title: labels.archiveTitle(artefact.title.trim() || artefact.slug),
            body: [
              labels.archiveBody,
              ...(readers.outside ? [readers.outside === 'anyone' ? kept.public : kept.groups] : []),
              ...(readers.shared ? [kept.links] : []),
            ].join(' '),
            label: labels.archive,
            cancel: messages(config).confirmation.cancel,
          }}
        />
      )}
    </section>
  )
}
