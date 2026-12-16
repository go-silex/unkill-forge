import type { Affiliation } from '../../core'
import type { ProviderMembership } from '../../core/provider-membership'
import type { ProviderSettings } from '../../settings'

type OidcSettings = Extract<ProviderSettings, { type: 'oidc' }>

export class IdentityDenied extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function exact(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, index) => exact(actual[index], value))
    )
  }
  if (!isObject(expected) || !isObject(actual)) return false
  const keys = Object.keys(expected)
  return (
    keys.length === Object.keys(actual).length &&
    keys.every((key) => Object.hasOwn(actual, key) && exact(actual[key], expected[key]))
  )
}

export function providerClaims(
  provider: OidcSettings,
  payload: Record<string, unknown>,
  userInfo: Record<string, unknown>,
  verifiedEmail: string | null,
): ProviderMembership & { workspaceAdmin?: { email: string; hd: string } } {
  for (const [claim, expected] of Object.entries(provider.requireClaims ?? {})) {
    if (
      !Object.hasOwn(payload, claim) ||
      !Object.hasOwn(userInfo, claim) ||
      !exact(payload[claim], expected) ||
      !exact(userInfo[claim], expected)
    ) {
      throw new IdentityDenied(`required_claim:${claim}`)
    }
  }
  const hd = typeof payload.hd === 'string' ? payload.hd : null
  if (provider.hostedDomains && (!hd || !provider.hostedDomains.includes(hd))) {
    throw new IdentityDenied('hosted_domain')
  }
  if (provider.workspaceAdmins) {
    const workspaceAdmin = provider.workspaceAdmins.find(
      (admin) => payload.email === admin.email && payload.hd === admin.hd,
    )
    if (
      typeof payload.sub !== 'string' ||
      !/\S/.test(payload.sub) ||
      payload.email_verified !== true ||
      !workspaceAdmin ||
      (Object.hasOwn(userInfo, 'email') && userInfo.email !== workspaceAdmin.email) ||
      (Object.hasOwn(userInfo, 'email_verified') && userInfo.email_verified !== true) ||
      (Object.hasOwn(userInfo, 'hd') && userInfo.hd !== workspaceAdmin.hd)
    )
      throw new IdentityDenied('workspace_admin')
    // Nomination sets the initial role, not the member's continuing affiliation.
    return { affiliation: null, groups: null, workspaceAdmin }
  }
  const rule = provider.internal
  let affiliation: Affiliation | null = null
  if (rule && 'claim' in rule && Object.hasOwn(userInfo, rule.claim)) {
    const value = userInfo[rule.claim]
    if (typeof value === 'boolean') affiliation = value ? 'internal' : 'external'
  }
  if (rule && 'domains' in rule) {
    const at = verifiedEmail?.lastIndexOf('@') ?? -1
    const domain =
      payload.iss === 'https://accounts.google.com' ? hd : at > 0 ? verifiedEmail?.slice(at + 1) : null
    if (domain && rule.domains.includes(domain.toLowerCase())) affiliation = 'internal'
  }

  const claim = provider.groupsClaim
  if (claim === undefined) return { affiliation, groups: null }
  const values = Object.hasOwn(userInfo, claim) ? userInfo[claim] : undefined
  if (!Array.isArray(values)) return { affiliation, groups: [] }
  if (values.length > 200) throw new IdentityDenied(`required_claim:${claim}`)
  return { affiliation, groups: values.filter((value): value is string => typeof value === 'string') }
}
