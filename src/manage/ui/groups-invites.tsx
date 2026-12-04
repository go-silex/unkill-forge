import type { Config } from '../../config'
import type { InviteGroupChoice } from '../../core/groups'
import type { GroupInviteRow } from '../../core/invites'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { Action, Fold, Table } from './page'

export function InviteGroupFields({ config, groups }: { config: Config; groups: InviteGroupChoice[] }) {
  if (!groups.length) return null
  const t = messages(config)
  return (
    <>
      <label>
        {t.groups.title}
        <select name="groupId" multiple>
          {(['internal', 'external'] as const).map((affiliation) => {
            const choices = groups.filter((group) => group.affiliation === affiliation)
            if (!choices.length) return null
            return (
              <optgroup label={t.affiliations[affiliation]}>
                {choices.map((group) => (
                  <option value={group.id} dir="auto">
                    {group.name}
                  </option>
                ))}
              </optgroup>
            )
          })}
        </select>
      </label>
      <p class="forge-admin-meta">{t.groups.inviteHelp}</p>
    </>
  )
}

export function GroupInvites({
  config,
  path,
  groupId,
  invites,
}: {
  config: Config
  path: string
  groupId: string
  invites: GroupInviteRow[]
}) {
  const t = messages(config)
  const { legacy, membership } = t
  if (!invites.length) return <p class="forge-empty">{membership.emptyInvites}</p>
  return (
    <Table
      columns={[
        membership.created,
        { folded: membership.affiliation },
        { folded: legacy.expires },
        { folded: legacy.status },
        t.admin.actions,
      ]}
    >
      {invites.map((invite) => {
        const { creatorName } = invite
        const affiliation = t.affiliations[invite.affiliation]
        const expires = time(config, invite.expiresAt)
        return (
          <tr key={invite.id}>
            <td>
              {creatorName && <>{membership.createdBy(creatorName)} · </>}
              {time(config, invite.createdAt)}
              <Fold label={membership.affiliation}>{affiliation}</Fold>
              <Fold label={legacy.expires}>{expires}</Fold>
              <Fold label={legacy.status}>{legacy.active}</Fold>
            </td>
            <td class="forge-col--folded">{affiliation}</td>
            <td class="forge-col--folded">{expires}</td>
            <td class="forge-col--folded">{legacy.active}</td>
            <td>
              {invite.canRevoke && (
                <Action
                  path={path}
                  action="revoke-invite"
                  label={legacy.revoke}
                  fields={{ groupId, inviteId: invite.id }}
                  variant="danger"
                  confirm={{
                    title: creatorName ? membership.revokeByTitle(creatorName) : membership.revokeTitle,
                    body: membership.revokeBody,
                    label: legacy.revoke,
                    cancel: t.confirmation.cancel,
                  }}
                />
              )}
            </td>
          </tr>
        )
      })}
    </Table>
  )
}
