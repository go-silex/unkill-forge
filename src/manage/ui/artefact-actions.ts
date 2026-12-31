import { z } from 'zod'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { artefactTitleMaxLength } from '../../core/artefact-head'
import { groupSlug } from '../../core/groups'
import { artefactPath } from '../../core/read-path'
import { delegatedAccess } from './delegated-access-form'
import { maxShareLabelLength } from './share-links'

// The forms of the Manage document detail.
export const id = z.uuid()
export const shareCopyFields = z.strictObject({ artefactId: id })
export const slug = z
  .string()
  .max(64)
  .refine((value) => artefactPath(`/a/${value}`)?.slug === value)
const visibility = z.enum(['private', 'public'])
const groupChoice = z
  .string()
  .transform((value) => value.split(' '))
  .pipe(z.tuple([z.string().regex(groupSlug), id]))
  .transform(([group, expectedGroupId]) => ({ group, expectedGroupId }))
const groupGrants = z
  .string()
  .transform((value) =>
    value.split(/\r\n?|\n/).flatMap((line) => {
      const grant = line.trim()
      return grant ? [grant.split(/\s+/)] : []
    }),
  )
  .pipe(z.array(z.tuple([z.string().regex(groupSlug), z.enum(artefactAccessValues)])).max(maxGroupGrants))
  .transform((grants) => grants.map(([group, access]) => ({ group, access, existingOnly: true as const })))
const revision = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .pipe(z.int().positive())
const confirmedCount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative())
const transferFields = { artefactId: id, expectedOwnerId: id, newOwnerId: id }
const tagsForm = z.strictObject({ action: z.literal('tags'), tags: z.string(), artefactId: id })
const renameForm = z.strictObject({ action: z.literal('rename'), slug, artefactId: id })
const deleteForm = z.strictObject({ action: z.literal('delete'), artefactId: id })
const titleForm = z.strictObject({
  action: z.literal('title'),
  title: z.string().trim().min(1).max(artefactTitleMaxLength),
  updatedAt: z.coerce.number().int().nonnegative(),
  artefactId: id,
})
const familyForm = z.strictObject({
  action: z.literal('family'),
  family: z.string().min(1),
  value: z.string(),
  added: z.string().trim(),
  artefactId: id,
})
const archiveForm = z.strictObject({ action: z.enum(['archive', 'unarchive']), artefactId: id })
const createShareForm = z.strictObject({
  action: z.literal('create-share'),
  artefactId: id,
  label: z.string().trim().max(maxShareLabelLength).optional(),
  key: z.string().optional(),
})
const revokeShareForm = z.strictObject({ action: z.literal('revoke-share'), id, artefactId: id })
const revokeAllForm = z.strictObject({ action: z.literal('revoke-all'), artefactId: id, confirmedCount })
export const artefactAction = z.discriminatedUnion('action', [
  z
    .strictObject({
      action: z.literal('access'),
      visibility: visibility.optional(),
      internalAccess: z.enum(internalAccessValues).optional(),
      groups: groupGrants.optional(),
      groupChoice: z.union([z.literal(''), groupChoice]).optional(),
      removeGroup: z.union([z.literal(''), z.string().regex(groupSlug)]).optional(),
      groupAccess: z.enum(artefactAccessValues).optional(),
      grantSnapshot: z.string().min(1).optional(),
      artefactId: id,
    })
    .refine(
      ({ groups, grantSnapshot, groupChoice, groupAccess, removeGroup }) =>
        (groups === undefined || grantSnapshot !== undefined) &&
        (!removeGroup || (groups !== undefined && grantSnapshot !== undefined)) &&
        (!groupChoice || (groups !== undefined && grantSnapshot !== undefined && groupAccess !== undefined)),
    ),
  revokeAllForm,
  z.strictObject({ action: z.literal('transfer'), ...transferFields }),
  z.strictObject({ action: z.literal('restore-revision'), revision, artefactId: id }),
  tagsForm,
  createShareForm,
  revokeShareForm,
  renameForm,
  deleteForm,
  titleForm,
  familyForm,
  archiveForm,
])
// The forms delegated mode serves, each on its operation's facts (#353, #354, #355). Any other form, such as
// one saved from a standalone page, is malformed and refused before a lookup.
const delegatedForms = [
  tagsForm,
  renameForm,
  deleteForm,
  titleForm,
  familyForm,
  archiveForm,
  createShareForm,
  revokeShareForm,
  revokeAllForm,
] as const
export const delegatedAction = z.discriminatedUnion('action', [delegatedAccess, ...delegatedForms])
