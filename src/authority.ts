import type { z } from 'zod'
import type { settings } from './settings'

type Inputs = Pick<
  z.output<typeof settings>,
  | 'AUTHORITY'
  | 'AUTH_PROVIDERS'
  | 'ADMIN_EMAILS'
  | 'ALLOW_MANUAL_GROUPS'
  | 'READ_ORIGIN'
  | 'MANAGE_ORIGIN'
  | 'SHORT_ORIGIN'
  | 'EXTERNAL_SHARING'
>

// Settings that make Forge a source of business rights. Delegated mode takes those rights from the
// application only, so each one is refused there rather than ignored.
const localRightSources = [
  'bootstrapAdmin',
  'workspaceAdmins',
  'directorySync',
  'autoJoin',
  'internal',
  'accessRequests',
] as const

function explicitKeys(raw: unknown): Set<string>[] {
  if (typeof raw !== 'string') return []
  const entries: unknown = JSON.parse(raw)
  return Array.isArray(entries)
    ? entries.map((entry) => new Set(entry && typeof entry === 'object' ? Object.keys(entry) : []))
    : []
}

// JSON.parse silently keeps the last of two equal keys, so one setting could name both modes. Compares
// the keys written, one for each colon outside a string, with those it kept.
function repeatsKey(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  let written = 0
  let quoted = false
  for (let at = 0; at < raw.length; at++) {
    const char = raw[at]
    if (char === '"') quoted = !quoted
    else if (quoted && char === '\\') at++
    else if (!quoted && char === ':') written++
  }
  // The reviver also visits the root, under one key more.
  let kept = -1
  JSON.parse(raw, function (this: unknown, _key, value) {
    if (!Array.isArray(this)) kept++
    return value
  })
  return written !== kept
}

// `raw` is the unparsed input. Defaults that only make sense standalone (`accessRequests`,
// `ALLOW_MANUAL_GROUPS`) are refused when set explicitly, not when omitted.
export function checkAuthority<T extends Inputs>(
  value: T,
  raw: Record<string, unknown>,
  ctx: z.RefinementCtx<T>,
) {
  const authority = value.AUTHORITY
  const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const unambiguous = (key: string) => {
    if (repeatsKey(raw[key])) issue([key], 'A key appears twice')
  }
  // In either mode: the last of two modes must not decide.
  unambiguous('AUTHORITY')
  if (authority.mode !== 'delegated') return
  unambiguous('AUTH_PROVIDERS')
  if (value.AUTH_PROVIDERS.length !== 1)
    issue(['AUTH_PROVIDERS'], 'Delegated authority requires exactly one sign-in provider')
  const source = value.AUTH_PROVIDERS.find((provider) => provider.id === authority.identitySource)
  if (source?.type !== 'oidc')
    issue(['AUTHORITY', 'identitySource'], 'Delegated authority must name the configured OIDC provider')
  if ([value.READ_ORIGIN, value.MANAGE_ORIGIN, value.SHORT_ORIGIN].includes(authority.application))
    issue(['AUTHORITY', 'application'], 'The application must not be a Forge origin')
  if (value.ADMIN_EMAILS.length) issue(['ADMIN_EMAILS'], 'Must be empty in delegated mode')
  if ('contractVersion' in authority) {
    // One switch cannot stand for the two opening powers of version 2, not even switched off.
    if (raw.EXTERNAL_SHARING !== undefined)
      issue(['EXTERNAL_SHARING'], 'Must be omitted under contract version 2')
  } else {
    unambiguous('EXTERNAL_SHARING')
    // The application owns the capability; a local group would be a second source of it.
    if (value.EXTERNAL_SHARING.restricted && value.EXTERNAL_SHARING.group !== undefined)
      issue(['EXTERNAL_SHARING', 'group'], 'Not allowed in delegated mode')
  }
  if (value.ALLOW_MANUAL_GROUPS && raw.ALLOW_MANUAL_GROUPS !== undefined)
    issue(['ALLOW_MANUAL_GROUPS'], 'Must be omitted or false in delegated mode')
  const explicit = explicitKeys(raw.AUTH_PROVIDERS)
  for (const [index, provider] of value.AUTH_PROVIDERS.entries()) {
    if (provider.type !== 'oidc') continue
    for (const key of localRightSources) {
      const set =
        key === 'accessRequests'
          ? provider.accessRequests && explicit[index]?.has(key)
          : provider[key] !== undefined && provider[key] !== false
      if (set) issue(['AUTH_PROVIDERS', index, key], 'Not allowed in delegated mode')
    }
  }
}
