import type { Child } from 'hono/jsx'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { readableFolders } from '../../core/folders'
import type { BrowserSession } from '../../core/index'
import type { OperationContext } from '../../core/operation'
import type { AdminTranslate } from '../../i18n'
import { folderShareLabels } from './folder-share-labels'
import { folderHref, folderName } from './folders'
import { Notice, page, pageLink, type UiContext } from './page'

// The frame of the pages about a folder and its client: sharing and preview.
export type FolderRequest = {
  c: UiContext
  session: BrowserSession
  t: AdminTranslate
  runtime: Runtime
  operation: OperationContext
  tag: string
}

export async function folderPage(
  { c, session, runtime, operation: { actor }, tag }: FolderRequest,
  { title, lead }: { title: string; lead?: string },
  content: Child,
) {
  const { config } = c.env
  const folders = await readableFolders(runtime, actor)
  const folder = folders.find((folder) => folder.tag === tag)
  if (!folder) throw new ArtefactError('not_found', 'Folder not found')
  return page(c, session, title, content, {
    actor,
    folders,
    scope: { folder: tag },
    lead,
    beforeTitle: pageLink(folderHref(folder), folderName(config, folder)),
  })
}

// A folder without a client to share with, and why.
export function noRecipient(request: FolderRequest, title: string, reason: string) {
  const { config } = request.c.env
  const { actor } = request.operation
  const labels = folderShareLabels(config)
  return folderPage(
    request,
    { title },
    <Notice config={config} tone="info">
      <p>{reason}</p>
      {(isDelegated(actor) ? actor.delegated.admin : actor.role === 'admin') && (
        <a class="forge-button" href="/admin/folders">
          {labels.setGroup}
        </a>
      )}
    </Notice>,
  )
}
