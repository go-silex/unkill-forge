import type { Config } from '../../config'
import type { Affiliation, Member, Role } from '../../core'
import { messages } from '../../i18n'
import { Action } from './page'

export const membersPath = '/admin/members'

function RoleSelect({ config, value = 'member' }: { config: Config; value?: Role }) {
  const { legacy, roles } = messages(config)
  return (
    <label>
      {legacy.role}
      <select name="role">
        <option value="member" selected={value === 'member'}>
          {roles.member}
        </option>
        <option value="admin" selected={value === 'admin'}>
          {roles.admin}
        </option>
      </select>
    </label>
  )
}

export function AffiliationSelect({ config, value = 'internal' }: { config: Config; value?: Affiliation }) {
  const { membership, affiliations } = messages(config)
  return (
    <label>
      {membership.affiliation}
      <select name="affiliation">
        <option value="internal" selected={value === 'internal'}>
          {affiliations.internal}
        </option>
        <option value="external" selected={value === 'external'}>
          {affiliations.external}
        </option>
      </select>
    </label>
  )
}

export function AdmissionFields({ config, affiliation }: { config: Config; affiliation?: Affiliation }) {
  return (
    <>
      <RoleSelect config={config} />
      <AffiliationSelect config={config} value={affiliation} />
      <p class="forge-admin-meta">{messages(config).membership.adminAffiliation}</p>
    </>
  )
}

export function MemberActions({
  config,
  member,
}: {
  config: Config
  member: Member & { provider: string | null }
}) {
  const {
    legacy,
    membership,
    confirmation: { cancel },
  } = messages(config)
  const fields = { id: member.id }
  if (member.status === 'removed') {
    return (
      <div class="forge-row-actions">
        <Action path={membersPath} action="reinstate" label={legacy.reinstate} fields={fields} />
      </div>
    )
  }
  const awaiting = member.status === 'pending'
  const mayRequireSignIn =
    member.provider !== null &&
    !config.providers.some((provider) => provider.type === 'github' && provider.id === member.provider)
  const removeLabel = awaiting ? membership.refuse : legacy.remove
  return (
    <div class="forge-row-actions">
      {awaiting ? (
        <Action
          path={membersPath}
          action="admit"
          label={membership.approve}
          fields={fields}
          sheet={{ title: membership.approveTitle(member.name), label: membership.approve, cancel }}
        >
          <AdmissionFields config={config} affiliation={member.affiliation} />
          {mayRequireSignIn && <p class="forge-admin-meta">{membership.adminCredentialsNotice}</p>}
        </Action>
      ) : (
        <>
          {member.affiliation === 'internal' && (
            <Action
              path={membersPath}
              action="role"
              label={legacy.changeRole}
              fields={fields}
              sheet={{ title: membership.changeRoleTitle(member.name), label: legacy.changeRole, cancel }}
            >
              <RoleSelect config={config} value={member.role} />
              {member.role !== 'admin' && mayRequireSignIn && (
                <p class="forge-admin-meta">{membership.adminCredentialsNotice}</p>
              )}
            </Action>
          )}
          {member.role === 'member' && (
            <Action
              path={membersPath}
              action="affiliation"
              label={membership.changeAffiliation}
              fields={fields}
              sheet={{
                title: membership.changeAffiliationTitle(member.name),
                label: membership.changeAffiliation,
                cancel,
              }}
            >
              <AffiliationSelect config={config} value={member.affiliation} />
              {member.affiliation === 'internal' && (
                <p class="forge-admin-meta">{membership.externalNotice}</p>
              )}
            </Action>
          )}
        </>
      )}
      <Action
        path={membersPath}
        action="remove"
        label={removeLabel}
        fields={{ ...fields, expect: member.status }}
        variant="danger"
        confirm={{
          title: awaiting ? membership.refuseTitle(member.name) : membership.removeTitle(member.name),
          body: awaiting ? membership.refuseBody : membership.removeBody,
          label: removeLabel,
          cancel,
        }}
      />
    </div>
  )
}
