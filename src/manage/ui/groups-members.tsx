import type { Config } from '../../config'
import type { GroupDetails } from '../../core/groups'
import type { GroupInviteRow } from '../../core/invites'
import { messages } from '../../i18n'
import { groupKindLabel, groupLabels, groupSourceLabel } from './group-labels'
import { GroupBindingControls, GroupBindingDetails } from './groups-binding-view'
import { GroupInvites } from './groups-invites'
import { Action, Avatar, Badge, Fold, pageLink, Table } from './page'
import { DesignatedGroupNote, isDesignatedGroup } from './sharing-notes'

export function GroupNameField({ config, value }: { config: Config; value?: string }) {
  return (
    <label>
      {messages(config).groups.name}
      <input type="text" name="name" value={value} maxlength={100} required />
    </label>
  )
}

type GroupCursors = {
  memberAfter?: string
  managerAfter?: string
  candidateAfter?: string
  inviteAfter?: string
}

type DetailView = {
  config: Config
  path: string
  group: GroupDetails
}

function Roster({ config, path, group, kind }: DetailView & { kind: 'member' | 'manager' }) {
  const t = messages(config)
  const managers = kind === 'manager'
  const rows = managers ? group.managers : group.members
  if (!rows.length)
    return <p class="forge-empty">{managers ? t.groups.emptyManagers : t.groups.emptyMembers}</p>
  const canRemove = group.provider === null && (!managers || group.canAdminister)
  const label = managers ? t.groups.removeManager : t.groups.removeMember
  const removeMemberBody = isDesignatedGroup(config, group.id)
    ? `${t.groups.removeMemberBody} ${t.sharing.removeBody}`
    : t.groups.removeMemberBody
  return (
    <Table columns={[t.legacy.member, { folded: t.legacy.email }, ...(canRemove ? [t.admin.actions] : [])]}>
      {rows.map(({ id, name, email }) => (
        <tr key={id}>
          <td>
            <div class="forge-member-identity">
              <Avatar name={name} />
              <strong dir="auto">{name}</strong>
            </div>
            {email && <Fold label={t.legacy.email}>{email}</Fold>}
          </td>
          <td class="forge-col--folded">{email ?? '—'}</td>
          {canRemove && (
            <td>
              <Action
                action={managers ? 'remove-manager' : 'remove-member'}
                path={path}
                label={label}
                fields={{ groupId: group.id, memberId: id }}
                variant="danger"
                confirm={{
                  title: t.membership.removeTitle(name),
                  label,
                  body: managers ? t.groups.removeManagerBody : removeMemberBody,
                  cancel: t.confirmation.cancel,
                }}
              />
            </td>
          )}
        </tr>
      ))}
    </Table>
  )
}

function CandidateForm({ config, path, group, kind }: DetailView & { kind: 'member' | 'manager' }) {
  const t = messages(config)
  const managers = kind === 'manager'
  const candidates = group.candidates.filter((candidate) =>
    managers ? candidate.canManage : candidate.canJoin,
  )
  if (!candidates.length) return null
  const label = managers ? t.groups.addManager : t.groups.addMember
  return (
    <Action
      action={managers ? 'add-manager' : 'add-member'}
      path={path}
      label={label}
      fields={{ groupId: group.id }}
      sheet={{ title: label, label, cancel: t.confirmation.cancel }}
    >
      <label>
        {t.groups.chooseCandidate}
        <select name="memberId" required>
          <option value="">{t.groups.chooseCandidate}</option>
          {candidates.map((candidate) => (
            <option value={candidate.id} dir="auto">
              {candidate.name}
              {candidate.email ? ` (${candidate.email})` : ''}
            </option>
          ))}
        </select>
      </label>
    </Action>
  )
}

export function GroupDetailsView({
  config,
  path,
  group,
  invitePage,
  cursors,
}: DetailView & {
  invitePage: { invites: GroupInviteRow[]; nextCursor?: string } | null
  cursors: GroupCursors
}) {
  const t = messages(config)
  const copy = groupLabels(config)
  const fields = { groupId: group.id }
  const synced = group.provider !== null
  const next = (key: keyof GroupCursors, cursor: string | undefined, fragment: string, label: string) => {
    if (!cursor) return null
    const query = new URLSearchParams()
    for (const [name, value] of Object.entries({ ...cursors, [key]: cursor })) {
      if (value) query.set(name, value)
    }
    return pageLink(`${path}?${query}#${fragment}`, label)
  }
  return (
    <>
      <DesignatedGroupNote config={config} group={group} />
      <dl>
        <dt>{t.groups.slug}</dt>
        <dd>
          <code>{group.slug}</code>
        </dd>
        <dt>{t.membership.affiliation}</dt>
        <dd>{t.affiliations[group.affiliation]}</dd>
        <dt>{t.groups.source}</dt>
        <dd>
          <Badge variant="muted">{groupSourceLabel(config, group.provider)}</Badge>
        </dd>
        <dt>{copy.kind}</dt>
        <dd>
          <Badge variant="muted">{groupKindLabel(config, group.kind)}</Badge>
        </dd>
        <dt>{copy.status}</dt>
        <dd>
          <Badge variant={group.status === 'archived' ? 'warn' : 'ok'}>{copy[group.status]}</Badge>
        </dd>
        <GroupBindingDetails config={config} group={group} />
      </dl>
      <GroupBindingControls config={config} group={group} path={path} />
      {group.canAdminister && !synced && (
        <div class="forge-toolbar">
          <Action
            action="rename"
            path={path}
            label={t.groups.rename}
            fields={fields}
            sheet={{ title: t.groups.rename, label: t.groups.rename, cancel: t.confirmation.cancel }}
          >
            <GroupNameField config={config} value={group.name} />
          </Action>
          <Action
            action="delete"
            path={path}
            label={t.groups.delete}
            fields={fields}
            variant="danger"
            confirm={{
              title: t.confirmation.deleteTitle(group.name),
              body: isDesignatedGroup(config, group.id)
                ? `${t.groups.deleteBody} ${t.sharing.deleteBody}`
                : t.groups.deleteBody,
              label: t.groups.delete,
              cancel: t.confirmation.cancel,
            }}
          />
        </div>
      )}
      <section id="members" class="forge-member-section" aria-labelledby="group-members-title">
        <h2 id="group-members-title">{t.members}</h2>
        {synced && <p>{t.groups.syncedMembers}</p>}
        <Roster config={config} path={path} group={group} kind="member" />
        {next('memberAfter', group.nextMemberAfter, 'members', t.legacy.nextMembers)}
      </section>
      {!synced && (
        <section id="managers" class="forge-member-section" aria-labelledby="group-managers-title">
          <h2 id="group-managers-title">{t.groups.managers}</h2>
          <Roster config={config} path={path} group={group} kind="manager" />
          {next('managerAfter', group.nextManagerAfter, 'managers', t.groups.nextManagers)}
        </section>
      )}
      {group.canAdminister && !synced && (group.candidates.length > 0 || group.nextCandidateAfter) && (
        <div id="candidates" class="forge-toolbar">
          {group.status === 'active' && (
            <CandidateForm config={config} path={path} group={group} kind="member" />
          )}
          <CandidateForm config={config} path={path} group={group} kind="manager" />
          {next('candidateAfter', group.nextCandidateAfter, 'candidates', t.groups.nextCandidates)}
        </div>
      )}
      {invitePage && (
        <section id="invites" class="forge-member-section" aria-labelledby="group-invites-title">
          <h2 id="group-invites-title">{t.legacy.inviteLinks}</h2>
          {group.status === 'active' && (
            <Action
              action="create-invite"
              path={path}
              fields={fields}
              label={t.legacy.createInvite}
              variant="primary"
            />
          )}
          <GroupInvites config={config} path={path} groupId={group.id} invites={invitePage.invites} />
          {next('inviteAfter', invitePage.nextCursor, 'invites', t.legacy.nextInvites)}
        </section>
      )}
    </>
  )
}
