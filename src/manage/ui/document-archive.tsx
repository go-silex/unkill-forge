import { messages } from '../../i18n'
import { lifecycleLabels } from './document-lifecycle-labels'
import type { DocumentPlace } from './document-place'
import type { DocumentView } from './document-view'
import { Action, Notice } from './page'

// Above the document, whichever panel is open.
export function ArchivedNotice({ view, place }: { view: DocumentView; place: DocumentPlace }) {
  const { config, artefact } = view
  if (artefact.archivedAt === undefined) return null
  const labels = lifecycleLabels(config)
  return (
    <Notice config={config} tone="info">
      <p>{labels.archivedNotice}</p>
      {artefact.access === 'manager' && (
        <Action
          action="unarchive"
          label={labels.unarchive}
          fields={{ artefactId: artefact.id }}
          path={place.action}
        />
      )}
    </Notice>
  )
}

// Beside deletion, for a Manager. Once the document is archived, the notice above it brings it back.
export function ArchiveSettings({ config, artefact, place }: DocumentView) {
  if (artefact.archivedAt !== undefined) return null
  const labels = lifecycleLabels(config)
  return (
    <section class="forge-panel-card">
      <h3>{labels.archive}</h3>
      <p>{labels.archiveHelp}</p>
      <Action
        action="archive"
        label={labels.archive}
        fields={{ artefactId: artefact.id }}
        path={place.action}
        sheet={{
          title: labels.archiveTitle(artefact.title.trim() || artefact.slug),
          body: labels.archiveBody,
          label: labels.archive,
          cancel: messages(config).confirmation.cancel,
        }}
      />
    </section>
  )
}
