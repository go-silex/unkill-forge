import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import type { Member } from '../../core'
import type { listMembers } from '../../core/admin'
import type { listInvites } from '../../core/invites'
import { adminCountLimit } from '../../core/pagination'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { MemberActions, membersPath } from './member-actions'
import { Action, Avatar, Badge, Fold, Table } from './page'

export function MemberSection({
  id,
  title,
  count,
  empty,
  next,
  children,
}: {
  id: string
  title: string
  count: number
  empty: string
  next: Child
  children: Child
}) {
  return (
    <section id={id} class="forge-member-section" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>
        {title} ({count > adminCountLimit ? `${adminCountLimit}+` : count})
      </h2>
      {children || <p class="forge-empty">{empty}</p>}
      {next}
    </section>
  )
}

export function MemberTable({
  config,
  members,
  status,
  actor,
}: {
  config: Config
  members: Awaited<ReturnType<typeof listMembers>>['members']
  status: Member['status']
  actor: string
}) {
  const common = messages(config)
  const { legacy: text, membership: copy, affiliations, roles } = common
  const awaiting = status === 'pending'
  const current = status === 'active'
  const dateLabel = awaiting ? copy.requested : current ? copy.accountCreated : copy.removedOn
  const columns = [
    text.member,
    { folded: text.email },
    { folded: text.provider },
    { folded: text.role },
    { folded: copy.affiliation },
    ...(current ? [{ folded: text.status }] : []),
    { folded: dateLabel },
    { folded: copy.lastSignIn },
    common.admin.actions,
  ]
  return (
    <Table columns={columns}>
      {members.map((member) => {
        const self = actor === member.id
        const date = time(config, status === 'removed' ? member.removedAt : member.createdAt)
        const lastSignIn = time(config, member.lastSignInAt)
        const badge = current ? <Badge variant="ok">{text.active}</Badge> : null
        return (
          <tr key={member.id}>
            <td>
              <div class="forge-member-identity">
                <Avatar name={member.name} />
                <strong dir="auto">{member.name}</strong>
                {awaiting && <Badge variant="warn">{text.pending}</Badge>}
                {self && <Badge variant="muted">{copy.you}</Badge>}
              </div>
              {member.email && (
                <span class="forge-fold forge-member-email" title={member.email} hidden>
                  {member.email}
                </span>
              )}
              {member.provider && <Fold label={text.provider}>{member.provider}</Fold>}
              <Fold label={text.role}>{roles[member.role]}</Fold>
              <Fold label={copy.affiliation}>{affiliations[member.affiliation]}</Fold>
              {current && <Fold>{badge}</Fold>}
              <Fold label={dateLabel}>{date}</Fold>
              {member.lastSignInAt !== null && <Fold label={copy.lastSignIn}>{lastSignIn}</Fold>}
            </td>
            <td class="forge-col--folded forge-member-email-cell">{member.email ?? '—'}</td>
            <td class="forge-col--folded">{member.provider ?? '—'}</td>
            <td class="forge-col--folded">{roles[member.role]}</td>
            <td class="forge-col--folded">{affiliations[member.affiliation]}</td>
            {current && <td class="forge-col--folded">{badge}</td>}
            <td class="forge-col--folded">{date}</td>
            <td class="forge-col--folded">{lastSignIn}</td>
            <td>{!self && <MemberActions config={config} member={member} />}</td>
          </tr>
        )
      })}
    </Table>
  )
}

export function InviteTable({
  config,
  invites,
}: {
  config: Config
  invites: Awaited<ReturnType<typeof listInvites>>['invites']
}) {
  const common = messages(config)
  const {
    legacy: text,
    membership: copy,
    affiliations,
    roles,
    confirmation: { cancel },
  } = common
  return (
    <Table
      columns={[
        text.role,
        { folded: copy.affiliation },
        { folded: common.groups.title },
        { folded: copy.created },
        { folded: text.expires },
        common.admin.actions,
      ]}
    >
      {invites.map((invite) => {
        const { creatorName } = invite
        const created = (
          <>
            {creatorName && <>{copy.createdBy(creatorName)} · </>}
            {time(config, invite.createdAt)}
          </>
        )
        const expires = time(config, invite.expiresAt)
        const groups = invite.groupNames.join(' · ') || '—'
        return (
          <tr key={invite.id}>
            <td>
              <span>{roles[invite.role]}</span> <Badge variant="ok">{copy.valid}</Badge>
              <Fold label={copy.affiliation}>{affiliations[invite.affiliation]}</Fold>
              <Fold label={common.groups.title}>{groups}</Fold>
              <Fold label={copy.created}>{created}</Fold>
              <Fold label={text.expires}>{expires}</Fold>
            </td>
            <td class="forge-col--folded">{affiliations[invite.affiliation]}</td>
            <td class="forge-col--folded" dir="auto">
              {groups}
            </td>
            <td class="forge-col--folded">{created}</td>
            <td class="forge-col--folded">{expires}</td>
            <td>
              <div class="forge-row-actions">
                <Action
                  path={membersPath}
                  action="revoke-invite"
                  label={text.revoke}
                  fields={{ id: invite.id }}
                  variant="danger"
                  confirm={{
                    title: creatorName ? copy.revokeByTitle(creatorName) : copy.revokeTitle,
                    body: copy.revokeBody,
                    label: text.revoke,
                    cancel,
                  }}
                />
              </div>
            </td>
          </tr>
        )
      })}
    </Table>
  )
}
