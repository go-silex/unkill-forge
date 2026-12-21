import { z } from 'zod'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { maxDescribedGroups } from '../../core/provider-client'

// The wire format of the delegated access form and of the choices carried to it (#354). References are
// opaque text: JSON keeps every character, including line breaks that a form submission rewrites.
export const grantField = 'grant'
const removal = 'remove'
const reference = z.string().min(1).max(256)
const decoded = z.string().transform((value, context): unknown => {
  try {
    return JSON.parse(value)
  } catch {
    context.addIssue({ code: 'custom', message: 'Expected JSON' })
    return z.NEVER
  }
})
const visibility = z.enum(['private', 'public'])
const internalAccess = z.enum(internalAccessValues)
const id = z.uuid()

export function grantValue(ref: string, access: (typeof artefactAccessValues)[number] | typeof removal) {
  return JSON.stringify([ref, access])
}

// Every row shown is submitted with its choice, so removing a grant is always explicit: a form that
// lost a row is malformed, never a removal. `shown…` is what the page displayed.
export const delegatedAccess = z
  .strictObject({
    action: z.literal('access'),
    artefactId: id,
    presentation: z.string().min(1).max(64),
    shownVisibility: visibility,
    shownInternalAccess: internalAccess,
    grantRows: z.string().regex(/^(0|[1-9][0-9]{0,2})$/),
    visibility,
    internalAccess,
    [grantField]: z
      .array(decoded.pipe(z.tuple([reference, z.enum([...artefactAccessValues, removal])])))
      .max(maxDescribedGroups)
      .default([]),
    removeHidden: z.literal('all').optional(),
  })
  .refine((form) => form[grantField].length === Number(form.grantRows))
  .transform((form) => ({
    action: 'delegated-access' as const,
    artefactId: form.artefactId,
    change: {
      visibility: form.visibility,
      internalAccess: form.internalAccess,
      shown: { visibility: form.shownVisibility, internalAccess: form.shownInternalAccess },
      presentation: form.presentation,
      groups: form[grantField].flatMap(([ref, access]) =>
        access === removal ? [] : [{ reference: ref, access }],
      ),
      removeHidden: form.removeHidden && (true as const),
    },
  }))

// Groups chosen on the discovery page for a document's form. They carry no authority: the page that
// shows them asks the application about each one again.
export const groupChoices = decoded.pipe(z.array(reference).max(maxGroupGrants))
export function choicesValue(references: readonly string[]) {
  return JSON.stringify([...new Set(references)])
}
