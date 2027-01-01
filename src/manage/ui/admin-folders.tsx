import type { Hono } from 'hono'
import { z } from 'zod'
import type { Config, Runtime } from '../../config'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import {
  type FolderSettings,
  listFolderSettings,
  maxFolderName,
  maxGroupReference,
  type RecipientGroup,
  setFolder,
} from '../../core/folder-settings'
import { folderFamily, readableFolders } from '../../core/folders'
import { messages } from '../../i18n'
import { operationBrowser, readAction, sessionOperation, settleAction } from './admin-browser'
import { folderSettingsLabels } from './folder-settings-labels'
import { Action, Fold, page, Table } from './page'

const foldersPath = '/admin/folders'
// Empty: no group, or no name when the page was shown.
const group = z.string().max(maxGroupReference)
const seen = {
  tag: z.string().max(artefactTagMaxLength),
  expectedName: z.string().max(maxFolderName),
  expectedGroup: group,
}
const folderAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('save'),
    ...seen,
    name: z.string().trim().min(1).max(maxFolderName),
    group,
  }),
  z.strictObject({ action: z.literal('remove'), ...seen }),
])

function FolderFields({
  config,
  current,
  groups,
}: {
  config: Config
  current?: FolderSettings
  groups: readonly RecipientGroup[]
}) {
  const labels = folderSettingsLabels(config)
  const delegated = config.authority.mode === 'delegated'
  return (
    <>
      <label>
        {labels.name}
        <input name="name" required maxlength={maxFolderName} value={current?.name} />
      </label>
      <div>
        {delegated ? (
          <label>
            {labels.groupReference}
            <input name="group" maxlength={maxGroupReference} value={current?.group ?? undefined} />
          </label>
        ) : (
          <label>
            {labels.group}
            <select name="group">
              <option value="">{labels.noGroup}</option>
              {groups
                .filter(({ id, active }) => active || id === current?.group)
                .map(({ id, name, slug, active }) => (
                  <option value={id} selected={id === current?.group}>
                    {labels.groupName(name, slug, active)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <small class="forge-admin-meta">{delegated ? labels.referenceHint : labels.groupHint}</small>
      </div>
    </>
  )
}

export function registerFolderPages(app: Hono<{ Bindings: Runtime }>) {
  const show = operationBrowser('manage.folders', 'admin', async (c, session, { actor }, t, runtime) => {
    const { config } = c.env
    const [folders, { settings, groups }] = await Promise.all([
      readableFolders(runtime, actor),
      listFolderSettings(runtime, actor),
    ])
    const labels = folderSettingsLabels(config)
    const { cancel } = messages(config).confirmation
    const groupNames = new Map(
      groups.map(({ id, name, slug, active }) => [id, labels.groupName(name, slug, active)]),
    )
    const prefix = folderFamily(config.catalogueFacets)?.prefix ?? ''
    const tags = folders.flatMap(({ tag }) => tag ?? [])
    return page(
      c,
      session,
      labels.title,
      <div class="forge-admin-split">
        <aside class="forge-admin-panel forge-admin-panel--first" aria-labelledby="new-folder">
          <h2 id="new-folder">{labels.add}</h2>
          <Action
            action="save"
            variant="primary"
            label={labels.save}
            fields={{ expectedName: '', expectedGroup: '' }}
          >
            <div>
              <label>
                {labels.tag}
                <input
                  name="tag"
                  required
                  maxlength={artefactTagMaxLength}
                  pattern={`${prefix}([a-z0-9\\-]*[a-z0-9])`}
                  placeholder={`${prefix}acme`}
                  aria-describedby="folder-tag-hint"
                />
              </label>
              <small class="forge-admin-meta" id="folder-tag-hint">
                {labels.tagHint(prefix)}
              </small>
            </div>
            <FolderFields config={config} groups={groups} />
          </Action>
        </aside>
        <section aria-label={labels.title}>
          {tags.length ? (
            <Table columns={[labels.folder, { folded: labels.group }, t('actions')]}>
              {tags.map((tag) => {
                // The names shown and the ones a form expects come from the same read.
                const current = settings.get(tag)
                const fields = {
                  tag,
                  expectedName: current?.name ?? '',
                  expectedGroup: current?.group ?? '',
                }
                const recipient = current?.group
                  ? (groupNames.get(current.group) ?? current.group)
                  : labels.noGroup
                return (
                  <tr key={tag}>
                    <td>
                      <strong>{current?.name ?? labels.unnamed}</strong>
                      <code class="forge-admin-meta">{tag}</code>
                      <Fold label={labels.group}>{recipient}</Fold>
                    </td>
                    <td class="forge-col--folded">{recipient}</td>
                    <td>
                      <div class="forge-row-actions">
                        <Action
                          action="save"
                          label={labels.edit}
                          fields={fields}
                          sheet={{
                            title: current ? `${current.name} · ${tag}` : tag,
                            label: labels.save,
                            cancel,
                          }}
                        >
                          <FolderFields config={config} current={current} groups={groups} />
                        </Action>
                        {current && (
                          <Action
                            action="remove"
                            variant="danger"
                            label={labels.remove}
                            fields={fields}
                            confirm={{
                              title: labels.removeTitle(current.name, tag),
                              body: labels.removeBody,
                              label: labels.remove,
                              cancel,
                            }}
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </Table>
          ) : (
            <p class="forge-empty">{labels.none}</p>
          )}
        </section>
      </div>,
      { actor, lead: labels.help },
    )
  })

  const change = sessionOperation(async (c, session, t, run) => {
    const input = await readAction(c, t, folderAction)
    if (input instanceof Response) return input
    const labels = folderSettingsLabels(c.env.config)
    const { tag, expectedName, expectedGroup } = input
    const next = input.action === 'save' ? { name: input.name, group: input.group || null } : null
    const expected = expectedName ? { name: expectedName, group: expectedGroup || null } : null
    return settleAction(c, session, foldersPath, () =>
      run(
        'manage.folder_action',
        async ({ actor }, runtime) => {
          await setFolder(runtime, actor, tag, next, expected)
          return { notice: next ? labels.saved : labels.removed, actor }
        },
        'admin',
      ),
    )
  })

  // Without a family of folders, the page does not exist.
  app.get(foldersPath, (c) => (folderFamily(c.env.config.catalogueFacets) ? show(c) : c.notFound()))
  app.post(foldersPath, (c) => (folderFamily(c.env.config.catalogueFacets) ? change(c) : c.notFound()))
}
