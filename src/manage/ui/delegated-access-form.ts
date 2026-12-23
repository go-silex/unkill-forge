import { z } from 'zod'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'

// The wire format of the delegated access form (#354). References are opaque text: JSON keeps every
// character, including line breaks that a form submission rewrites. The ownership form shares it.
export const grantField = 'grant'
const maxRows = maxGroupGrants + 1
const removal = 'remove'
export const reference = z.string().min(1).max(256)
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

// Visibility and internal access are empty until the Manager picks another value, so an old form never
// restores what someone else changed. Every grant shown is submitted with its choice, so removing one
// is always explicit.
const fields = {
  action: z.literal('access'),
  artefactId: id,
  presentation: z.string().min(1).max(64),
  visibility: z.enum(['', 'private', 'public']),
  internalAccess: z.enum(['', ...internalAccessValues]),
  [grantField]: z
    .array(decoded.pipe(z.tuple([reference, z.enum([...artefactAccessValues, removal])])))
    .max(maxRows)
    .default([]),
  removeHidden: z.literal('all').optional(),
}
const submitted = (form: z.output<z.ZodObject<typeof fields>>) => ({
  action: 'delegated-access' as const,
  artefactId: form.artefactId,
  change: {
    visibility: form.visibility || undefined,
    internalAccess: form.internalAccess || undefined,
    presentation: form.presentation,
    groups: form[grantField].flatMap(([ref, access]) =>
      access === removal ? [] : [{ reference: ref, access }],
    ),
    removed: form[grantField].flatMap(([ref, access]) => (access === removal ? [ref] : [])),
    removeHidden: form.removeHidden && (true as const),
  },
})
export const delegatedAccess = z.strictObject(fields).transform(submitted)
// Contract version 2: `shareLink=create` also creates a share link, in the same write.
export const contextualAccess = z
  .strictObject({ ...fields, shareLink: z.literal('create').optional() })
  .transform(({ shareLink, ...form }) => {
    const { change, ...document } = submitted(form)
    return { ...document, change: { ...change, shareLink: shareLink && (true as const) } }
  })
