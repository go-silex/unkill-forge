import { z } from 'zod'
import { artefactAccessValues, type InternalAccess, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import type { Visibility } from '../../core/artefact-head'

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
type Submitted = Omit<z.output<z.ZodObject<typeof fields>>, 'action' | 'presentation' | 'internalAccess'> & {
  presentation?: string
  internalAccess?: z.output<typeof fields.internalAccess>
}
const submitted = (form: Submitted) => ({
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
// Contextual versions: `shareLink=create` also creates a share link, in the same write. No page that a read
// shows presents the groups, so a form that names none carries no presentation.
const reviewFields = {
  ...fields,
  presentation: fields.presentation.optional(),
  shareLink: z.literal('create').optional(),
  // What the review showed, sent back by its confirmation.
  fromVisibility: z.enum(['private', 'public']).optional(),
  fromLinks: z.string().max(64).optional(),
}
const contextualFields = { ...reviewFields, fromInternalAccess: z.enum(internalAccessValues).optional() }
// Contract version 3: no page asks for an internal access level. One that arrives anyway, whatever it holds,
// goes to the core, which refuses the whole request.
const inheritedFields = { ...reviewFields, internalAccess: z.string().optional() }
type ContextualFields = Submitted & {
  shareLink?: 'create'
  fromVisibility?: Visibility
  fromInternalAccess?: InternalAccess
  fromLinks?: string
}
const contextualChange = ({
  shareLink,
  fromVisibility,
  fromInternalAccess,
  fromLinks,
  ...form
}: ContextualFields) => {
  const { change, ...document } = submitted(form)
  return {
    ...document,
    action: 'contextual-access' as const,
    change: {
      ...change,
      shareLink: shareLink && (true as const),
      from: { visibility: fromVisibility, internalAccess: fromInternalAccess, links: fromLinks },
    },
  }
}
const inheritedChange = ({
  internalAccess,
  ...form
}: Omit<ContextualFields, 'internalAccess'> & {
  internalAccess?: string
}) => {
  const { change, ...document } = contextualChange(form)
  return { ...document, change: { ...change, internalAccess: internalAccess as InternalAccess | undefined } }
}
export const contextualAccess = {
  '2': z.strictObject(contextualFields).transform(contextualChange),
  '3': z.strictObject(inheritedFields).transform(inheritedChange),
}
export type ContextualChange = z.output<(typeof contextualAccess)['2']>
// The steps before that write, which change nothing: see the groups, with one to add, and review a change.
const review = { action: z.literal('review-access') }
const reviewGroups = z.strictObject({
  action: z.literal('review-groups'),
  artefactId: id,
  add: decoded.pipe(reference).optional(),
})
export const contextualStep = {
  '2': z.discriminatedUnion('action', [
    z
      .strictObject({ ...contextualFields, ...review })
      .transform((form) => ({ ...contextualChange(form), action: 'review-access' as const })),
    reviewGroups,
  ]),
  '3': z.discriminatedUnion('action', [
    z
      .strictObject({ ...inheritedFields, ...review })
      .transform((form) => ({ ...inheritedChange(form), action: 'review-access' as const })),
    reviewGroups,
  ]),
}
