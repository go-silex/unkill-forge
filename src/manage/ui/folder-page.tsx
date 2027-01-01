import type { Child } from 'hono/jsx'
import type { Runtime } from '../../config'
import { ArtefactError } from '../../core/artefact-error'
import { readableFolders } from '../../core/folders'
import type { BrowserSession } from '../../core/index'
import type { OperationContext } from '../../core/operation'
import type { AdminTranslate } from '../../i18n'
import { folderHref, folderName } from './folders'
import { page, pageLink, type UiContext } from './page'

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
