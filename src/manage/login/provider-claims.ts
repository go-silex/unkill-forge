import type { Affiliation } from '../../core'
import type { ProviderMembership } from '../../core/provider-membership'
import type { ProviderSettings } from '../../settings'

type OidcSettings = Extract<ProviderSettings, { type: 'oidc' }>

export class IdentityDenied extends Error {}

export function providerClaims(
  provider: OidcSettings,
  payload: Record<string, unknown>,
  userInfo: Record<string, unknown>,
  verifiedEmail: string | null,
): ProviderMembership {
  const hd = typeof payload.hd === 'string' ? payload.hd : null
  if (provider.hostedDomains && (!hd || !provider.hostedDomains.includes(hd))) {
    throw new IdentityDenied('hosted_domain')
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
