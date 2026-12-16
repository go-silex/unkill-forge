import { z } from 'zod'
import type { BrowserSession } from '../../core'
import { validDirectoryPathKey } from '../../core/directory-groups'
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
const bindingSnapshot = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return undefined
    try {
      return JSON.parse(value)
    } catch {
      return undefined
    }
  },
  z.strictObject({
    version: z.string().max(64),
    provider: z.string().nullable(),
    binding: z
      .strictObject({
        source: z.string(),
        externalType: z.string(),
        externalId: z.string(),
      })
      .nullable(),
  }),
)
export const groupBindingAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('link-directory'),
    ...identity,
    source: z.string().max(64),
    externalType: z.string().max(32),
    externalId: z.string(),
  }),
  z.strictObject({ action: z.literal('unlink-directory'), groupId: z.uuid(), bindingSnapshot }),
  z.strictObject({
    action: z.literal('rekey-directory'),
    groupId: z.uuid(),
    bindingSnapshot,
    slug: z.string().regex(groupSlug),
  }),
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
  const isLink = input.action === 'link-directory'
  const key = isLink
    ? { source: input.source, externalType: input.externalType, externalId: input.externalId }
    : null
  if (
    key &&
    (/[\r\n]/.test(key.externalId) ||
      !validDirectoryPathKey(key) ||
      !config.providers.some((p) => p.type === 'oidc' && p.directorySync && p.id === key.source))
  )
    return error(400)
  const expected: BindingSnapshot =
    input.action === 'link-directory'
      ? { provider: null, binding: null, version: input.bindingVersion }
      : input.bindingSnapshot
  const now = Date.now()
  const changed =
    input.action === 'link-directory'
      ? await linkGroup(
          db,
          session.member.id,
          group,
          { source: input.source, externalType: input.externalType, externalId: input.externalId },
          config.providers,
          now,
          expected,
        )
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
