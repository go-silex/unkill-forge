import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { changeMember, countHumanMembers, listMembers } from '../../core/admin'
import { listInviteGroupChoices } from '../../core/groups'
import { countInvites, createInvite, inviteKey, listInvites, revokeInvite } from '../../core/invites'
import { readForm } from '../../http'
import { manageError } from '../access'
import { flash } from './flash'
import { InviteGroupFields } from './groups-invites'
import { AdmissionFields, membersPath } from './member-actions'
import { idSchema, memberAdmin, roleSchema, withQuery } from './member-admin'
import { InviteTable, MemberSection, MemberTable } from './member-tables'
import { Action, page, pageLink } from './page'

export const memberPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const affiliationSchema = z.enum(['internal', 'external'])
const memberAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('admit'), id: idSchema, role: roleSchema, affiliation: affiliationSchema }),
  z.object({ action: z.literal('role'), id: idSchema, role: roleSchema }),
  z.object({ action: z.literal('affiliation'), id: idSchema, affiliation: affiliationSchema }),
  z.object({ action: z.literal('remove'), id: idSchema, expect: z.enum(['pending', 'active']).optional() }),
  z.object({ action: z.literal('reinstate'), id: idSchema }),
  z.object({ action: z.literal('create-invite'), role: roleSchema, affiliation: affiliationSchema }),
  z.object({ action: z.literal('revoke-invite'), id: z.string().regex(inviteKey) }),
])

memberPages.get(membersPath, async (c) => {
  const admin = await memberAdmin(c)
  if (admin instanceof Response) return admin
  const { session, config, db, common, text, actor } = admin
  const {
    membership: copy,
    confirmation: { cancel },
  } = common
  const inviteCursor = c.req.query('inviteAfter')
  const cursors = {
    pendingAfter: idSchema.safeParse(c.req.query('pendingAfter')).data,
    after: idSchema.safeParse(c.req.query('after')).data,
    inviteAfter: inviteCursor && inviteKey.test(inviteCursor) ? inviteCursor : undefined,
    removedAfter: idSchema.safeParse(c.req.query('removedAfter')).data,
  }
  const [
    pending,
    active,
    removed,
    { invites, nextCursor: nextInvite },
    memberCounts,
    inviteCount,
    inviteGroups,
  ] = await Promise.all([
    listMembers(db, actor, { kind: 'human', status: 'pending', after: cursors.pendingAfter }),
    listMembers(db, actor, { kind: 'human', status: 'active', after: cursors.after }),
    listMembers(db, actor, { kind: 'human', status: 'removed', after: cursors.removedAfter }),
    listInvites(db, actor, cursors.inviteAfter),
    countHumanMembers(db, actor),
    countInvites(db, actor),
    listInviteGroupChoices(db, actor),
  ])
  const next = (key: keyof typeof cursors, cursor: string | undefined, section: string, label: string) =>
    cursor && pageLink(`${withQuery(membersPath, { ...cursors, [key]: cursor })}#${section}`, label)

  return page(
    c,
    session,
    common.members,
    <>
      <MemberSection
        id="pending"
        title={copy.awaiting}
        count={memberCounts.pending}
        empty={copy.emptyPending}
        next={next('pendingAfter', pending.nextCursor, 'pending', copy.nextPending)}
      >
        {pending.members.length > 0 && (
          <MemberTable config={config} members={pending.members} status="pending" actor={actor} />
        )}
      </MemberSection>
      <MemberSection
        id="active"
        title={common.members}
        count={memberCounts.active}
        empty={copy.emptyActive}
        next={next('after', active.nextCursor, 'active', text.nextMembers)}
      >
        {active.members.length > 0 && (
          <MemberTable config={config} members={active.members} status="active" actor={actor} />
        )}
      </MemberSection>
      <MemberSection
        id="invites"
        title={text.inviteLinks}
        count={inviteCount}
        empty={copy.emptyInvites}
        next={next('inviteAfter', nextInvite, 'invites', text.nextInvites)}
      >
        {invites.length > 0 && <InviteTable config={config} invites={invites} />}
      </MemberSection>
      <MemberSection
        id="removed"
        title={text.removed}
        count={memberCounts.removed}
        empty={copy.emptyRemoved}
        next={next('removedAfter', removed.nextCursor, 'removed', copy.nextRemoved)}
      >
        {removed.members.length > 0 && (
          <MemberTable config={config} members={removed.members} status="removed" actor={actor} />
        )}
      </MemberSection>
    </>,
    {
      lead: copy.lead,
      actions: (
        <Action
          path={membersPath}
          action="create-invite"
          variant="primary"
          label={copy.invite}
          sheet={{ title: copy.invite, label: text.createInvite, cancel }}
        >
          <AdmissionFields config={config} />
          <InviteGroupFields config={config} groups={inviteGroups} />
        </Action>
      ),
    },
  )
})

memberPages.post(membersPath, async (c) => {
  const admin = await memberAdmin(c)
  if (admin instanceof Response) return admin
  const {
    session,
    config,
    text,
    actor,
    common: { membership },
  } = admin
  const fields = await readForm(c.req.raw, 'groupId')
  const form = memberAction.safeParse(fields ? Object.fromEntries(fields) : null)
  const groupIds = z.array(idSchema).safeParse(fields?.getAll('groupId'))
  if (!form.success || !groupIds.success || (groupIds.data.length && form.data.action !== 'create-invite'))
    return manageError(config, 400, text.invalidMemberAction, { home: '/artefacts' })
  const { data } = form
  const now = Date.now()
  if (data.action === 'create-invite') {
    const token = await createInvite(c.env, actor, data.role, data.affiliation, now, groupIds.data)
    if (!token) return flash(c, session, membersPath, text.inviteNotAllowed)
    const url = `${config.manageOrigin}/invite/${token}`
    return flash(c, session, membersPath, text.inviteCreated, { secret: url, recorded: true })
  }
  let githubProviders: string[] | undefined
  if ('role' in data && data.role === 'admin') {
    githubProviders = []
    for (const provider of config.providers) {
      if (provider.type === 'github') githubProviders.push(provider.id)
    }
  }
  const changed =
    data.action === 'revoke-invite'
      ? await revokeInvite(c.env, actor, data.id, now)
      : await changeMember(
          c.env,
          actor,
          data.id,
          data.action,
          'role' in data ? data.role : undefined,
          now,
          data.action === 'remove' ? data.expect : undefined,
          'affiliation' in data ? data.affiliation : undefined,
          githubProviders,
        )
  if (changed && data.id === actor) {
    // The old admin page can no longer consume this session's flash.
    if (data.action === 'remove') return c.redirect('/', 303)
    if (data.action === 'role' && data.role === 'member') return c.redirect('/artefacts', 303)
  }
  const notices = {
    admit: text.admitDone,
    role: text.roleDone,
    affiliation: membership.affiliationDone,
    remove: data.action === 'remove' && data.expect === 'pending' ? text.refuseDone : text.removeDone,
    reinstate: text.reinstateDone,
    'revoke-invite': text.inviteRevoked,
  }
  const notice = changed ? notices[data.action] : text.memberNotAllowed
  return flash(c, session, membersPath, notice, { recorded: changed })
})
