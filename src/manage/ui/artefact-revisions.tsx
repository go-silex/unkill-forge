import type { ArtefactDetails } from '../../core/artefacts'
import { encodeFilePath } from '../../core/revision-entry'
import type { AdminTranslate, DetailLabels } from '../../i18n'
import { Badge, Table } from './page'

export function RevisionMessage({ message, label }: { message: string; label: string }) {
  return message.length > 160 ? (
    <>
      <p>{message.slice(0, 160).toWellFormed()}…</p>
      <details>
        <summary>{label}</summary>
        <p>{message}</p>
      </details>
    </>
  ) : (
    <p>{message}</p>
  )
}

export function RevisionFiles({
  artefact,
  readBase,
  labels,
  t,
}: {
  artefact: ArtefactDetails
  readBase: string
  labels: DetailLabels
  t: AdminTranslate
}) {
  return artefact.files.length > 0 ? (
    <Table columns={[t('file'), { secondary: t('type') }, t('size')]}>
      {artefact.files.map((file) => (
        <tr>
          <td title={file.path}>
            <a href={readBase + encodeFilePath(file.path)}>
              <code>{file.path}</code>
            </a>
            {file.path === artefact.entryPath && (
              <>
                {' '}
                <Badge variant="entry">{labels.entryPage}</Badge>
              </>
            )}
          </td>
          <td class="forge-col--secondary" title={file.type}>
            {file.type}
          </td>
          <td>{file.size}</td>
        </tr>
      ))}
    </Table>
  ) : (
    <p class="forge-empty">{t('noResults')}</p>
  )
}
