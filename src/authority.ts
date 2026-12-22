import type { z } from 'zod'
import type { Authority, settings } from './settings'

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

// `raw` is the unparsed input. Defaults that only make sense standalone (`accessRequests`,
// `ALLOW_MANUAL_GROUPS`) are refused when set explicitly, not when omitted.
export function checkAuthority<T extends Inputs>(
  value: T,
  raw: Record<string, unknown>,
  ctx: z.RefinementCtx<T>,
) {
  const authority = value.AUTHORITY
  if (authority.mode !== 'delegated') return
  const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  if (value.AUTH_PROVIDERS.length !== 1)
    issue(['AUTH_PROVIDERS'], 'Delegated authority requires exactly one sign-in provider')
  const source = value.AUTH_PROVIDERS.find((provider) => provider.id === authority.identitySource)
  if (source?.type !== 'oidc')
    issue(['AUTHORITY', 'identitySource'], 'Delegated authority must name the configured OIDC provider')
  if ([value.READ_ORIGIN, value.MANAGE_ORIGIN, value.SHORT_ORIGIN].includes(authority.application))
    issue(['AUTHORITY', 'application'], 'The application must not be a Forge origin')
  if (value.ADMIN_EMAILS.length) issue(['ADMIN_EMAILS'], 'Must be empty in delegated mode')
  // The application owns the capability; a local group would be a second source of it.
  if (value.EXTERNAL_SHARING.restricted && value.EXTERNAL_SHARING.group !== undefined)
    issue(['EXTERNAL_SHARING', 'group'], 'Not allowed in delegated mode')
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

// The only startup gate for delegated mode. go-silex/unkill-forge#312 alone may lift it.
export function startupRefusal(authority: Authority): string | null {
  return authority.mode === 'delegated' ? 'AUTHORITY: delegated mode is not available in this release' : null
}
