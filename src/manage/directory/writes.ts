import { z } from 'zod'
import {
  type DirectoryMembershipResult,
  replaceDirectoryGroupMembers,
  replaceDirectoryMemberGroups,
} from '../../core/directory-group-memberships'
import { type DirectoryGroupKey, upsertDirectoryGroup } from '../../core/directory-groups'
import { validDirectoryString } from '../../core/directory-keys'
import { upsertDirectoryMember } from '../../core/directory-members'
import type { LocalRuntime } from '../../core/local-authority'
import { readBoundedBody } from '../../http'
import { directoryError, directoryJson } from './responses'

const bodyLimit = 256 * 1024
const affiliation = z.enum(['internal', 'external'])
const name = z
  .string()
  .trim()
  .refine((value) => validDirectoryString(value, 100))
const member = z.strictObject({
  name,
  email: z.email().nullable().optional(),
  affiliation,
  status: z.enum(['active', 'removed']),
  role: z.enum(['member', 'admin']).optional(),
})
const group = z.strictObject({
  name,
  kind: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/)
    .nullable()
    .optional(),
  affiliation,
  slugHint: z.string().optional(),
  status: z.enum(['active', 'archived']).optional(),
})
// Enforce the count before validating entries, even if every entry is invalid.
const membershipSet = z.custom<unknown[]>((value) => Array.isArray(value) && value.length <= 5000)
const groupMembers = z.strictObject({ subjects: membershipSet.pipe(z.array(z.string())) })
const memberGroups = z.strictObject({
  groups: membershipSet.pipe(z.array(z.strictObject({ externalType: z.string(), externalId: z.string() }))),
})
type Target =
  | { member: string }
  | { group: DirectoryGroupKey }
  | { groupMembers: DirectoryGroupKey }
  | { memberGroups: string }

const invalidInput = () => directoryError(400, 'invalid_input', 'Invalid directory request body')
const failures = {
  admin_not_allowed: [409, 'Directory sync cannot create or promote an administrator'],
  admin_cannot_be_external: [409, 'An administrator cannot have external affiliation'],
  last_admin_protected: [409, 'The last active administrator cannot be removed'],
  identity_retired: [409, 'This identity has been retired'],
  affiliation_immutable: [409, 'A group’s affiliation cannot change'],
  affiliation_mismatch: [409, 'Affiliations do not match'],
  group_archived: [409, 'The group is archived'],
  invalid_input: [400, 'Invalid directory request body'],
  not_found: [404, 'Directory resource not found'],
  unprocessable: [422, 'Unknown or inactive subjects or group bindings'],
} as const

function failure(code: keyof typeof failures, invalid?: string[]): Response {
  const [status, message] = failures[code]
  return directoryError(status, code, invalid ? `${message}: ${JSON.stringify(invalid)}` : message)
}

export async function directoryWrite(
  request: Request,
  runtime: LocalRuntime,
  source: string,
  target: Target,
): Promise<Response> {
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
  if (type !== 'application/json')
    return directoryError(415, 'unsupported_media_type', 'Content-Type must be application/json')
  const bytes = await readBoundedBody(request, bodyLimit)
  if (bytes === null) return directoryError(413, 'payload_too_large', 'Request body exceeds 256 KiB')
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    return invalidInput()
  }
  const now = Date.now()
  if ('member' in target) {
    const parsed = member.safeParse(body)
    if (!parsed.success) return invalidInput()
    const result = await upsertDirectoryMember(runtime, source, target.member, parsed.data, now)
    return 'error' in result ? failure(result.error) : directoryJson(result, result.created ? 201 : 200)
  }
  if ('group' in target) {
    const parsed = group.safeParse(body)
    if (!parsed.success) return invalidInput()
    const result = await upsertDirectoryGroup(runtime, target.group, parsed.data, now)
    if (!result.ok) return failure(result.error)
    if ('group' in result) return directoryJson(result.group, result.group.created ? 201 : 200)
    return directoryJson({ archived: result.archived, created: result.created })
  }
  const result = await replaceMemberships(runtime, source, target, body, now)
  if (!result.ok) return failure(result.error, result.invalid)
  const { ok: _, ...data } = result
  return directoryJson(data)
}

async function replaceMemberships(
  runtime: LocalRuntime,
  source: string,
  target: { groupMembers: DirectoryGroupKey } | { memberGroups: string },
  body: unknown,
  now: number,
): Promise<DirectoryMembershipResult> {
  if ('groupMembers' in target) {
    const parsed = groupMembers.safeParse(body)
    if (parsed.success)
      return replaceDirectoryGroupMembers(runtime, target.groupMembers, parsed.data.subjects, now)
  } else {
    const parsed = memberGroups.safeParse(body)
    if (parsed.success)
      return replaceDirectoryMemberGroups(runtime, source, target.memberGroups, parsed.data.groups, now)
  }
  return { ok: false, error: 'invalid_input' }
}
