import type { Config } from '../../config'
import type { GroupDetails } from '../../core/groups'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { Action } from './page'

type Props = { config: Config; group: GroupDetails }

export function GroupBindingDetails({ config, group }: Props) {
  const fr = config.locale === 'fr'
  const binding = group.binding
  if (!binding) return null
  return (
    <>
      <dt>{fr ? 'Identifiant de la source' : 'Directory source ID'}</dt>
      <dd>
        <code>{binding.source}</code>
      </dd>
      <dt>{fr ? 'Type externe' : 'External type'}</dt>
      <dd>
        <code>{binding.externalType}</code>
      </dd>
      <dt>{fr ? 'Identifiant externe' : 'External ID'}</dt>
      <dd>
        <code>{binding.externalId}</code>
      </dd>
      <dt>{fr ? 'Dernière synchronisation' : 'Last synced'}</dt>
      <dd>{time(config, binding.lastSyncedAt)}</dd>
    </>
  )
}

export function GroupBindingControls({ config, group, path }: Props & { path: string }) {
  if (!group.canAdminister) return null
  const fr = config.locale === 'fr'
  const cancel = messages(config).confirmation.cancel
  const fields = { groupId: group.id, bindingVersion: group.bindingVersion }
  const sources = config.providers.filter((p) => p.type === 'oidc' && p.directorySync)
  if (group.provider === null) {
    if (!sources.length) return null
    const label = fr ? 'Lier à une source annuaire' : 'Link to directory source'
    return (
      <Action
        action="link-directory"
        path={path}
        label={label}
        fields={fields}
        sheet={{
          title: label,
          label,
          cancel,
          body: fr
            ? 'La liaison supprime immédiatement les membres, les gestionnaires et les invitations inutilisées. Les accès accordés au groupe sont conservés.'
            : 'Linking immediately removes members, managers and unused invitations. Group grants are preserved.',
        }}
      >
        <label>
          {fr ? 'Source' : 'Source'}
          <select name="source" required>
            {sources.map((p) => (
              <option value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label>
          {fr ? 'Type externe' : 'External type'}
          <input name="externalType" maxlength={32} required />
        </label>
        <label>
          {fr ? 'Identifiant externe' : 'External ID'}
          <textarea name="externalId" rows={1} required />
        </label>
      </Action>
    )
  }
  const expected = {
    groupId: group.id,
    bindingSnapshot: JSON.stringify({
      version: group.bindingVersion,
      provider: group.provider,
      binding: group.binding
        ? {
            source: group.binding.source,
            externalType: group.binding.externalType,
            externalId: group.binding.externalId,
          }
        : null,
    }),
  }
  const unlink = fr ? 'Détacher de la source' : 'Unlink from source'
  const rekey = fr ? 'Modifier le slug' : 'Edit slug'
  return (
    <div class="forge-toolbar">
      <Action
        action="rekey-directory"
        path={path}
        label={rekey}
        fields={expected}
        sheet={{ title: rekey, label: rekey, cancel }}
      >
        <label>
          {fr ? 'Slug' : 'Slug'}
          <input name="slug" value={group.slug} maxlength={64} required />
        </label>
      </Action>
      <Action
        action="unlink-directory"
        path={path}
        label={unlink}
        fields={expected}
        variant="danger"
        confirm={{
          title: unlink,
          label: unlink,
          cancel,
          body: fr
            ? 'Le détachement supprime immédiatement tous les membres du groupe. Les accès accordés au groupe sont conservés.'
            : 'Unlinking immediately removes all group members. Group grants are preserved.',
        }}
      />
    </div>
  )
}
