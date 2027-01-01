import type { Hono } from 'hono'
import type { Config, Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { previewFolder } from '../../core/folder-preview'
import { folderGroup } from '../../core/folder-settings'
import { folderFamily } from '../../core/folders'
import { localGroup } from '../../core/group-share-recipient'
import { sessionOperation } from './admin-browser'
import { type FolderRequest, folderPage } from './folder-page'
import { folderShareLabels } from './folder-share-labels'
import { documentKinds, folderHref, folderPreviewHref, previewPath } from './folders'
import { Notice, pageLink, Table } from './page'

const en = {
  title: 'Preview as the client',
  lead: 'The documents of this folder that the people of the client group can read.',
  notice: 'This is a preview. You are still signed in as yourself.',
  // Always shown: it must not tell whether such documents exist.
  unseen: 'Documents that you cannot open yourself are not listed here.',
  missing: 'To show the client another document, leave the preview and choose “Share with the client”.',
  leave: 'Leave the preview',
  empty: 'No document to show here.',
}
const fr: typeof en = {
  title: 'Aperçu côté client',
  lead: 'Les documents de ce dossier que les personnes du groupe client peuvent lire.',
  notice: 'Ceci est un aperçu. C’est toujours votre compte qui est connecté.',
  unseen: 'Les documents que vous ne pouvez pas ouvrir vous-même ne sont pas indiqués ici.',
  missing:
    'Pour montrer un autre document au client, quittez l’aperçu et choisissez « Partager avec le client ».',
  leave: 'Quitter l’aperçu',
  empty: 'Aucun document à montrer ici.',
}
export const folderPreviewLabels = ({ locale }: Pick<Config, 'locale'>) => ({ en, fr })[locale]

async function preview(request: FolderRequest, cursor?: string) {
  const { c, t, runtime, operation, tag } = request
  const { actor } = operation
  const { config } = c.env
  const labels = folderPreviewLabels(config)
  const group = await folderGroup(runtime, actor, tag)
  // Checks who may preview, whatever the folder is linked to.
  const { artefacts, changed, nextCursor } = await previewFolder(runtime, actor, tag, group ?? '', cursor)
  const { noGroup, closedGroup, document, type } = folderShareLabels(config)
  const closed = group !== null && !isDelegated(actor) && !(await localGroup(runtime.env.DB, group))
  const missing = group === null ? noGroup : closed && closedGroup
  const leave = (
    <a class="forge-button" href={folderHref({ tag, archived: false })}>
      {labels.leave}
    </a>
  )
  if (missing)
    return folderPage(
      request,
      { title: labels.title },
      <Notice config={config} tone="info">
        <p>{missing}</p>
        {leave}
      </Notice>,
    )
  const href = folderPreviewHref(tag)
  return folderPage(
    request,
    { title: labels.title, lead: labels.lead },
    <div class="forge-choice__review">
      <Notice config={config} tone="info">
        <p>{labels.notice}</p>
        {leave}
      </Notice>
      {changed ? (
        <Notice config={config} tone="info">
          <p>{t('catalogueChanged')}</p>
          <a class="forge-button" href={href}>
            {t('catalogueRestart')}
          </a>
        </Notice>
      ) : artefacts.length ? (
        <Table columns={[document, type]}>
          {artefacts.map(({ title, tags }) => (
            <tr>
              <th scope="row">{title}</th>
              <td>{documentKinds(config, tags)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p>{labels.empty}</p>
      )}
      {nextCursor && pageLink(`${href}&cursor=${encodeURIComponent(nextCursor)}`, t('next'))}
      <p>
        {labels.unseen} {labels.missing}
      </p>
    </div>,
  )
}

export function registerFolderPreviewPage(app: Hono<{ Bindings: Runtime }>) {
  const show = sessionOperation(
    async (c, session, t, run) =>
      run(
        'manage.folder_preview',
        (operation, runtime) =>
          preview(
            { c, session, t, runtime, operation, tag: c.req.query('facet') ?? '' },
            c.req.query('cursor'),
          ),
        'internal',
      ),
    true,
  )
  // Without a family of folders, the page does not exist.
  app.get(previewPath, (c) => (folderFamily(c.env.config.catalogueFacets) ? show(c) : c.notFound()))
}
