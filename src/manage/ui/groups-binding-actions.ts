import { z } from 'zod'
import type { BrowserSession } from '../../core'
import { validDirectoryKey, validDirectoryPathKey } from '../../core/directory-groups'
import { type BindingSnapshot, linkGroup, rekeyGroup, unlinkGroup } from '../../core/group-bindings'
import { type GroupDetails, groupSlug } from '../../core/groups'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { flash } from './flash'
import type { UiContext } from './page'

const identity = {
  groupId: z.uuid(),
  bindingVersion: z.string().max(64),
}
const snapshot = {
  ...identity,
  source: z.string().max(64),
  externalType: z.string().max(32),
  externalId: z.string(),
}
export const groupBindingAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('link-directory'), ...snapshot }),
  z.strictObject({ action: z.literal('unlink-directory'), ...snapshot }),
  z.strictObject({ action: z.literal('rekey-directory'), ...snapshot, slug: z.string().regex(groupSlug) }),
])
type GroupBindingInput = z.output<typeof groupBindingAction>

type Group = Pick<GroupDetails, 'id' | 'slug' | 'canAdminister'>

export async function runGroupBindingAction(
  c: UiContext,
  session: BrowserSession,
  group: Group,
  input: GroupBindingInput,
) {
  const {
    config,
    env: { DB: db },
  } = c.env
  const t = messages(config)
  const error = (status: 400 | 403 | 404 | 409) =>
    manageError(
      config,
      status,
      status === 400
        ? t.admin.malformed
        : status === 403
          ? t.admin.forbidden
          : status === 404
            ? t.admin.not_found
            : t.admin.conflict,
      { home: '/artefacts' },
    )
  if (input.groupId !== group.id) return error(404)
  if (!group.canAdminister) return error(403)
  const key = { source: input.source, externalType: input.externalType, externalId: input.externalId }
  const isLink = input.action === 'link-directory'
  if (
    isLink &&
    (!validDirectoryPathKey(key) ||
      !config.providers.some((p) => p.type === 'oidc' && p.directorySync && p.id === key.source))
  )
    return error(400)
  if (
    !isLink &&
    (!input.source ||
      !!input.externalType !== !!input.externalId ||
      (input.externalType && !validDirectoryKey(key)))
  )
    return error(400)
  const expected: BindingSnapshot = isLink
    ? { provider: null, binding: null, version: input.bindingVersion }
    : { provider: input.source, binding: input.externalType ? key : null, version: input.bindingVersion }
  const now = Date.now()
  const changed = isLink
    ? await linkGroup(db, session.member.id, group, key, config.providers, now, expected)
    : input.action === 'unlink-directory'
      ? await unlinkGroup(db, session.member.id, group, now, expected)
      : await rekeyGroup(db, session.member.id, group, input.slug, now, expected)
  if (!changed) return error(409)
  const path = `/groups/${input.action === 'rekey-directory' ? input.slug : group.slug}`
  const notice =
    config.locale === 'fr'
      ? isLink
        ? 'Groupe lié à la source.'
        : input.action === 'unlink-directory'
          ? 'Groupe détaché de la source.'
          : 'Identifiant du groupe modifié.'
      : isLink
        ? 'Group linked to the source.'
        : input.action === 'unlink-directory'
          ? 'Group unlinked from the source.'
          : 'Group slug changed.'
  return flash(c, session, path, notice, { recorded: true, list: '/groups' })
}
