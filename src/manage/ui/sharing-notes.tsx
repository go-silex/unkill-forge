import type { Config } from '../../config'
import type { DesignatedGroup } from '../../core/external-sharing'
import { messages } from '../../i18n'
import { Notice } from './page'

// `capable` is the core's answer for the operation's actor; null when the restriction is off.
type Capability = { config: Config; capable: boolean | null }

export function SharingNote({ config, capable }: Capability) {
  if (capable === null) return null
  const t = messages(config).sharing
  return (
    <>
      <h3>{t.title}</h3>
      <p>{capable ? t.held : t.missing}</p>
      {!capable && <p>{t.stillAllowed}</p>}
      <p>{t.reach}</p>
    </>
  )
}

export function LinkSharingNote({
  config,
  capable,
  reason,
}: Capability & { reason: 'missingLink' | 'missingShortLink' | 'missingRetarget' }) {
  return capable === false ? <p>{messages(config).sharing[reason]}</p> : null
}

// Why a designated group enables nobody, or null when its members hold the capability.
function unusable(config: Config, group: { affiliation: string; status: string } | null) {
  const t = messages(config).sharing
  if (!group) return t.noGroup
  if (group.affiliation !== 'internal') return t.notInternal
  return group.status === 'active' ? null : t.archived
}

// For administrators: whether the deployment restricts external sharing, and to whom.
export function SharingPolicy({ config, group }: { config: Config; group: DesignatedGroup | null }) {
  const t = messages(config).sharing
  if (!config.externalSharing.restricted) return <p>{t.unrestricted}</p>
  return (
    <Notice config={config} tone={group?.holders ? 'info' : 'warn'} title={t.title}>
      <p>{unusable(config, group) ?? t.active(group?.holders ?? 0)}</p>
      {group && (
        <p>
          {t.groupLabel}{' '}
          <a href={`/groups/${group.slug}`} dir="auto">
            {group.name}
          </a>
        </p>
      )}
    </Notice>
  )
}

export function isDesignatedGroup({ externalSharing: policy }: Config, groupId: string) {
  return policy.restricted && policy.group === groupId
}

export function DesignatedGroupNote({
  config,
  group,
}: {
  config: Config
  group: { id: string; affiliation: string; status: string }
}) {
  if (!isDesignatedGroup(config, group.id)) return null
  const t = messages(config).sharing
  const reason = unusable(config, group)
  return (
    <Notice config={config} tone={reason ? 'warn' : 'info'} title={t.title}>
      <p>{reason ?? t.designated}</p>
      <p>{t.designatedChange}</p>
    </Notice>
  )
}
