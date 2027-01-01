import { z } from 'zod'
import { artefactAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'

// The wire format of the delegated access form (#354). References are opaque text: JSON keeps every
// character, including line breaks that a form submission rewrites. The ownership form shares it.
export const grantField = 'grant'
const maxRows = maxGroupGrants + 1
const removal = 'remove'
const reference = z.string().min(1).max(256)
// Every grant and one new group must fit: a UTF-16 unit takes at most nine bytes once encoded.
export const accessFormLimit = maxRows * (256 * 9 + 64) + 1024
export const decoded = z.string().transform((value, context): unknown => {
  try {
    return JSON.parse(value)
  } catch {
    context.addIssue({ code: 'custom', message: 'Expected JSON' })
    return z.NEVER
  }
})
const id = z.uuid()

export function grantValue(ref: string, access: (typeof artefactAccessValues)[number] | typeof removal) {
  return JSON.stringify([ref, access])
}

// Visibility and inherited access are empty until the Manager picks another value, so an old form never
// restores what someone else changed. Every grant shown is submitted with its choice, so removing one is
// always explicit.
const fields = {
  artefactId: id,
  // No page that a read shows presents the groups, so a form that names none carries no presentation.
  presentation: z.string().min(1).max(64).optional(),
  visibility: z.enum(['', 'private', 'public']),
  inheritsAccess: z.enum(['', 'on', 'off']).default(''),
  // No page asks for an internal access level. One that arrives anyway, whatever it holds, goes to the core,
  // which refuses the whole request.
  internalAccess: z.string().optional(),
  [grantField]: z
    .array(decoded.pipe(z.tuple([reference, z.enum([...artefactAccessValues, removal])])))
    .max(maxRows)
    .default([]),
  removeHidden: z.literal('all').optional(),
  // Also creates a share link, in the same write.
  shareLink: z.literal('create').optional(),
  // What the review showed, sent back by its confirmation.
  fromVisibility: z.enum(['private', 'public']).optional(),
  fromInheritsAccess: z.enum(['on', 'off']).optional(),
  fromGrants: z.coerce.number().int().nonnegative().optional(),
  fromLinks: z.string().max(64).optional(),
}
const asked = (choice?: string) => (choice ? choice === 'on' : undefined)
const submitted = ({ artefactId, [grantField]: grants, ...form }: z.output<z.ZodObject<typeof fields>>) => ({
  artefactId,
  change: {
    visibility: form.visibility || undefined,
    inheritsAccess: asked(form.inheritsAccess),
    internalAccess: form.internalAccess,
    presentation: form.presentation,
    groups: grants.flatMap(([ref, access]) => (access === removal ? [] : [{ reference: ref, access }])),
    removed: grants.flatMap(([ref, access]) => (access === removal ? [ref] : [])),
    removeHidden: form.removeHidden && (true as const),
    shareLink: form.shareLink && (true as const),
    from: {
      visibility: form.fromVisibility,
      inheritsAccess: asked(form.fromInheritsAccess),
      grants: form.fromGrants,
      links: form.fromLinks,
    },
  },
})
export const delegatedAccess = z
  .strictObject({ action: z.literal('access'), ...fields })
  .transform((form) => ({ action: 'delegated-access' as const, ...submitted(form) }))
export type DelegatedChange = z.output<typeof delegatedAccess>
// The steps before that write, which change nothing: see the groups, with one to add, and review a change.
export const delegatedStep = z.discriminatedUnion('action', [
  z
    .strictObject({ action: z.literal('review-access'), ...fields })
    .transform((form) => ({ action: 'review-access' as const, ...submitted(form) })),
  z.strictObject({
    action: z.literal('review-groups'),
    artefactId: id,
    add: decoded.pipe(reference).optional(),
  }),
])
