import { z } from 'zod'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { artefactTitleMaxLength } from '../../core/artefact-head'
import { externalGroupTypePattern } from '../../core/group-metadata'
import { unlisted } from './tool'

// Argument schemas shared by the MCP tool modules.
export const slug = z.string().describe('1–64 lowercase letters, digits or internal hyphens')
export const tag = z.string().describe('1–32 lowercase letters, digits or internal hyphens')
export const tags = z.array(tag).describe('Up to 10 distinct tags; duplicates are ignored and [] clears them')
export const title = z.string().max(artefactTitleMaxLength)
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

// In delegated mode nothing sets an internal level. One that is passed, whatever it holds, reaches the core, which refuses the
// whole request once the caller's rank is known; it is never dropped.
export const internalLevel = z.unknown().optional().meta(unlisted)
