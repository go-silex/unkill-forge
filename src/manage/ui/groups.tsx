import { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { designatedSharingGroup } from '../../core/external-sharing'
import {
  changeGroup,
  createGroup,
  getGroupDetails,
  getManageableGroup,
  groupSlug,
  hasManagedGroups,
  listManagedGroups,
} from '../../core/groups'
import { createGroupInvite, inviteKey, listGroupInvites, revokeGroupInvite } from '../../core/invites'
import { readForm } from '../../http'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { browser, nextPage } from './admin-browser'
import { flash } from './flash'
import { groupDirectory } from './group-directory'
import { groupKindLabel, groupLabels, groupSourceLabel } from './group-labels'
import { groupBindingAction, runGroupBindingAction } from './groups-binding-actions'
import { GroupFiltersForm, groupFilterQuery, groupFilters } from './groups-filters'
import { GroupDetailsView, GroupNameField } from './groups-members'
import { AffiliationSelect } from './member-actions'
import { Action, Badge, Fold, page, pageLink, Table, type UiContext } from './page'
import { SharingPolicy } from './sharing-notes'

export const groupPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const groupsPath = '/groups'
const detailRoute = '/groups/:slug'
const detailPath = (slug: string) => `${groupsPath}/${slug}`
const id = z.uuid()
const name = z.string().trim().min(1).max(100)
const createAction = z.strictObject({
  action: z.literal('create'),
  slug: z.string().regex(groupSlug),
  name,
  affiliation: z.enum(['internal', 'external']),
})
const detailAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), groupId: id, name }),
  z.strictObject({ action: z.literal('delete'), groupId: id }),
  z.strictObject({
    action: z.enum(['add-member', 'remove-member', 'add-manager', 'remove-manager']),
    groupId: id,
    memberId: id,
  }),
  z.strictObject({ action: z.literal('create-invite'), groupId: id }),
  z.strictObject({ action: z.literal('revoke-invite'), groupId: id, inviteId: z.string().regex(inviteKey) }),
])

function groupError(c: UiContext, status: 400 | 403 | 404) {
  const { config } = c.env
  const { admin } = messages(config)
  const lead = status === 400 ? admin.malformed : status === 403 ? admin.forbidden : admin.not_found
  return manageError(config, status, lead, { home: '/artefacts' })
}

// Delegated, `/groups` only searches the application's groups; local groups are not administered (#311).
groupPages.get(groupsPath, (c, next) =>
  c.env.config.authority.mode === 'delegated' ? groupDirectory(c) : next(),
)
groupPages.get(
  groupsPath,
  browser('member', async (c, session, actor, admin) => {
    const {
      config,
      env: { DB: db },
    } = c.env
    const t = messages(config)
    const copy = groupLabels(config)
    const filters = groupFilters(new URL(c.req.url).searchParams)
    if (!filters) return groupError(c, 400)
    const { groups, nextCursor, canCreate, kinds } = await listManagedGroups(
      db,
      actor.id,
      c.req.query('cursor'),
      filters,
    )
    if (actor.affiliation === 'external' && !groups.length && !(await hasManagedGroups(db, actor.id)))
      return groupError(c, 403)
    const { externalSharing: policy } = config
    const designated =
      canCreate && policy.restricted ? await designatedSharingGroup(db, policy.group, actor) : null
    return page(
      c,
      session,
      t.groups.title,
      <>
        {canCreate && <SharingPolicy config={config} group={designated} />}
        <GroupFiltersForm config={config} path={groupsPath} kinds={kinds} filters={filters} />
        {groups.length ? (
          <Table
            columns={[
              t.groups.name,
              { folded: t.membership.affiliation },
              { folded: t.groups.source },
              t.groups.memberCount,
            ]}
          >
            {groups.map((group) => {
              const affiliation = t.affiliations[group.affiliation]
              const source = <Badge variant="muted">{groupSourceLabel(config, group.provider)}</Badge>
              return (
                <tr key={group.id}>
                  <td>
                    {group.manageable ? (
                      <a href={detailPath(group.slug)} dir="auto">
                        {group.name}
                      </a>
                    ) : (
                      <strong dir="auto">{group.name}</strong>
                    )}
                    <div class="forge-member-identity">
                      <Badge variant="muted">{groupKindLabel(config, group.kind)}</Badge>
                      <Badge variant={group.status === 'archived' ? 'warn' : 'ok'}>
                        {copy[group.status]}
                      </Badge>
                    </div>
                    <Fold>{group.slug}</Fold>
                    <Fold label={t.membership.affiliation}>{affiliation}</Fold>
                    <Fold label={t.groups.source}>{source}</Fold>
                  </td>
                  <td class="forge-col--folded">{affiliation}</td>
                  <td class="forge-col--folded">{source}</td>
                  <td>{group.memberCount}</td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <p class="forge-empty">{t.groups.empty}</p>
        )}
        {nextPage(groupsPath, nextCursor, admin('next'), groupFilterQuery(filters))}
      </>,
      {
        lead: t.groups.lead,
        actions: canCreate && config.allowManualGroups && (
          <Action
            action="create"
            path={groupsPath}
            label={t.groups.create}
            variant="primary"
            sheet={{ title: t.groups.create, label: t.groups.create, cancel: t.confirmation.cancel }}
          >
            <GroupNameField config={config} />
            <label>
              {t.groups.slug}
              <input type="text" name="slug" maxlength={64} required />
            </label>
            <AffiliationSelect config={config} />
          </Action>
        ),
      },
    )
  }),
)

groupPages.post(
  groupsPath,
  browser('admin', async (c, session, actor) => {
    if (!c.env.config.allowManualGroups) return groupError(c, 403)
    const form = await readForm(c.req.raw)
    const parsed = createAction.safeParse(form && Object.fromEntries(form))
    if (!parsed.success) return groupError(c, 400)
    const {
      env: { DB: db },
      config,
    } = c.env
    const { slug, name, affiliation } = parsed.data
    const result = await createGroup(db, actor.id, { slug, name, affiliation }, Date.now())
    if (result === 'invalid') return groupError(c, 400)
    const t = messages(config)
    const recorded = result === 'created'
    return flash(c, session, groupsPath, recorded ? t.groups.created : t.admin.conflict, { recorded })
  }),
)

groupPages.get(
  detailRoute,
  browser('member', async (c, session, actor) => {
    const slug = c.req.path.slice(groupsPath.length + 1)
    if (!groupSlug.test(slug)) return groupError(c, 404)
    const {
      env: { DB: db },
      config,
    } = c.env
    const inviteAfter = c.req.query('inviteAfter')
    const cursors = {
      memberAfter: id.safeParse(c.req.query('memberAfter')).data,
      managerAfter: id.safeParse(c.req.query('managerAfter')).data,
      candidateAfter: id.safeParse(c.req.query('candidateAfter')).data,
      inviteAfter: inviteAfter && inviteKey.test(inviteAfter) ? inviteAfter : undefined,
    }
    const group = await getGroupDetails(db, actor.id, slug, cursors)
    if (!group) return groupError(c, 404)
    const invitePage =
      group.provider === null ? await listGroupInvites(db, actor.id, group, cursors.inviteAfter) : null
    return page(
      c,
      session,
      group.name,
      <GroupDetailsView
        config={config}
        path={detailPath(slug)}
        group={group}
        invitePage={invitePage}
        cursors={cursors}
      />,
      { beforeTitle: pageLink(groupsPath, messages(config).groups.title), flashGroupId: group.id },
    )
  }),
)

groupPages.post(
  detailRoute,
  browser('member', async (c, session, actor) => {
    const slug = c.req.path.slice(groupsPath.length + 1)
    if (!groupSlug.test(slug)) return groupError(c, 404)
    const {
      env: { DB: db },
      config,
    } = c.env
    const group = await getManageableGroup(db, actor.id, slug)
    if (!group) return groupError(c, 404)
    const form = await readForm(c.req.raw)
    const fields = form && Object.fromEntries(form)
    const binding = groupBindingAction.safeParse(fields)
    if (binding.success) return runGroupBindingAction(c, session, group, binding.data)
    const parsed = detailAction.safeParse(fields)
    if (!parsed.success) return groupError(c, 400)
    const input = parsed.data
    if (input.groupId !== group.id) return groupError(c, 404)
    const { action } = input
    const path = detailPath(slug)
    const now = Date.now()
    const t = messages(config)
    const synced = group.provider !== null
    if (action === 'create-invite' || action === 'revoke-invite' || action === 'remove-member') {
      if (synced) return groupError(c, 403)
    } else if (!group.canAdminister || synced) {
      return groupError(c, 403)
    }
    if (action === 'create-invite') {
      const token = await createGroupInvite(db, actor.id, group, now)
      if (!token) return flash(c, session, path, t.legacy.inviteNotAllowed)
      return flash(c, session, path, t.legacy.inviteCreated, {
        groupId: group.id,
        secret: `${config.manageOrigin}/invite/${token}`,
        recorded: true,
        list: groupsPath,
      })
    }
    if (action === 'revoke-invite') {
      const changed = await revokeGroupInvite(db, actor.id, group, input.inviteId, now)
      return flash(c, session, path, changed ? t.legacy.inviteRevoked : t.legacy.inviteNotAllowed, {
        recorded: changed,
        list: groupsPath,
      })
    }
    const changed = await changeGroup(db, actor.id, group, input, now)
    const notices = {
      rename: t.groups.renamed,
      delete: t.groups.deleted,
      'add-member': t.groups.memberAdded,
      'remove-member': t.groups.memberRemoved,
      'add-manager': t.groups.managerAdded,
      'remove-manager': t.groups.managerRemoved,
    }
    return flash(
      c,
      session,
      changed && action === 'delete' ? groupsPath : path,
      changed ? notices[action] : t.admin.conflict,
      { recorded: changed, list: groupsPath },
    )
  }),
)
