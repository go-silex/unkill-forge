import { z } from 'zod'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { externalGroupTypePattern } from '../../core/group-metadata'

// Argument schemas shared by the MCP tool modules.
export const slug = z.string().describe('1–64 lowercase letters, digits or internal hyphens')
export const tag = z.string().describe('1–32 lowercase letters, digits or internal hyphens')
export const tags = z.array(tag).describe('Up to 10 distinct tags; duplicates are ignored and [] clears them')
export const title = z.string().max(200)
const groupAccess = z.enum(artefactAccessValues)
const externalGroup = z.strictObject({
  source: z.string().min(1).max(64),
  externalType: z.string().regex(externalGroupTypePattern),
  externalId: z
    .string()
    .min(1)
    .max(256)
    .refine((id) => !id.includes('\0')),
})
export const audienceFields = {
  internalAccess: z.enum(internalAccessValues).optional(),
  groups: z
    .array(
      z.union([
        z.strictObject({ group: slug.max(64), access: groupAccess }),
        z.strictObject({ externalGroup, access: groupAccess }),
      ]),
    )
    .max(maxGroupGrants)
    .optional()
    .describe(
      'Replace all group grants by slug or external binding from list_groups; omit to keep them or pass [] to clear them. New or changed grants require active groups. External groups are Reader only.',
    ),
}
// Delegated groups are the application's opaque references, never local slugs or bindings.
export const groupReferences = z.array(
  z.strictObject({ reference: z.string().min(1).max(256), access: groupAccess }),
)
export const delegatedAudienceFields = {
  visibility: z.enum(['private', 'public']).optional(),
  internalAccess: z.enum(internalAccessValues).optional(),
  groups: groupReferences
    .max(maxGroupGrants)
    .optional()
    .describe(
      'The complete list of visible groups to keep or add, by reference from get_artefact or list_groups; a visible group left out loses its grant. Omit to keep every grant. Hidden grants are never listed and stay. New or changed grants require active groups; external groups are Reader only.',
    ),
  removeHiddenGroups: z
    .literal(true)
    .optional()
    .describe(
      'Remove all the hidden grants get_artefact counted, active and inactive. Only with explicit approval of that count.',
    ),
  presentation: z
    .string()
    .max(64)
    .optional()
    .describe('audience.presentation from get_artefact; required with groups or removeHiddenGroups'),
}
export const path = z.string().describe('Relative POSIX file path; no hidden or empty segments')
export const cursor = z.string().optional().describe('Cursor from the previous page')
export const revision = z.int().positive()
export const inlineFile = z.strictObject({
  path,
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).optional().describe('Defaults to utf8'),
})
export const uploadFile = z.strictObject({ path, uploadId: z.uuid() })
export const uploadRequest = z.strictObject({
  path: path.max(1024),
  size: z.int().nonnegative(),
  sha256: z
    .string()
    .length(64)
    .regex(/^[a-f0-9]+$/),
  contentType: z
    .string()
    .max(255)
    .pipe(
      z
        .string()
        .regex(
          /^[!#$%&'*+.^_`|~\w-]+\/[!#$%&'*+.^_`|~\w-]+(?:[ \t]*;[ \t]*[!#$%&'*+.^_`|~\w-]+=(?:[!#$%&'*+.^_`|~\w-]+|"(?:[\t !#-[\]-~]|\\[\t -~])*"))*$/,
        ),
    )
    .optional(),
})
