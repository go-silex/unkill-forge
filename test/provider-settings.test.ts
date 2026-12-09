import { describe, expect, it } from 'vitest'
import { settings, settingsIssues } from '../src/settings'

const oidc = {
  type: 'oidc',
  id: 'team',
  label: 'Team SSO',
  issuer: 'https://id.example.com',
  clientId: 'forge-test-client',
}

function parseProvider(options: Record<string, unknown> = {}) {
  return settings.safeParse({
    FORGE_NAME: 'Test Forge',
    READ_ORIGIN: 'https://forge.example.com',
    MANAGE_ORIGIN: 'https://manage.forge.example.com',
    ADMIN_EMAILS: 'admin@example.com',
    AUTH_PROVIDERS: JSON.stringify([{ ...oidc, ...options }]),
  })
}

describe('OIDC provider settings', () => {
  it('defaults to access requests without an affiliation or auto-join rule', () => {
    const parsed = parseProvider()
    expect(parsed.data?.AUTH_PROVIDERS[0]).toMatchObject({ autoJoin: false, accessRequests: true })
    expect(parsed.data?.AUTH_PROVIDERS[0]).not.toHaveProperty('internal')
    expect(parsed.data?.AUTH_PROVIDERS[0]).not.toHaveProperty('groupsClaim')
  })

  it('accepts domain and claim rules with strict booleans', () => {
    const domains = parseProvider({ internal: { domains: ['Example.COM'] }, autoJoin: true })
    expect(domains.data?.AUTH_PROVIDERS[0]).toMatchObject({
      internal: { domains: ['example.com'] },
      autoJoin: true,
    })
    const claim = parseProvider({ internal: { claim: 'staff' }, groupsClaim: 'teams', accessRequests: false })
    expect(claim.data?.AUTH_PROVIDERS[0]).toMatchObject({
      internal: { claim: 'staff' },
      groupsClaim: 'teams',
      accessRequests: false,
    })
  })

  it('rejects the legacy option with a diagnostic naming its replacement', () => {
    const parsed = parseProvider({ autoJoinRole: 'viewer', autoJoin: true })
    expect(parsed.success).toBe(false)
    expect(parsed.error && settingsIssues(parsed.error)).toEqual([
      'AUTH_PROVIDERS.0.autoJoinRole: autoJoinRole has been replaced by autoJoin (a boolean)',
    ])
  })

  it.each([{ autoJoin: 'true' }, { accessRequests: 1 }, { groupsClaim: '' }, { groupsClaim: ['teams'] }])(
    'rejects malformed option %j',
    (options) => expect(parseProvider(options).success).toBe(false),
  )

  it.each([
    {},
    { claim: '' },
    { claim: 'staff', domains: ['example.com'] },
    { claim: 'staff', unexpected: true },
    { domains: [] },
    { domains: ['https://example.com'] },
  ])('rejects malformed affiliation rule %j', (internal) => {
    expect(parseProvider({ internal }).success).toBe(false)
  })
})

describe('slide current classes', () => {
  const base = {
    FORGE_NAME: 'Test Forge',
    READ_ORIGIN: 'https://forge.example.com',
    MANAGE_ORIGIN: 'https://manage.forge.example.com',
    ADMIN_EMAILS: 'admin@example.test',
    AUTH_PROVIDERS: JSON.stringify([{ ...oidc }]),
  }

  it('defaults to no extra current-slide classes', () => {
    expect(settings.safeParse(base).data?.SLIDE_CURRENT_CLASSES).toEqual([])
  })

  it('accepts ten class names and rejects a space or an eleventh', () => {
    const names = ['present', 'current', 'is-active']
    expect(
      settings.safeParse({ ...base, SLIDE_CURRENT_CLASSES: names.join(',') }).data?.SLIDE_CURRENT_CLASSES,
    ).toEqual(names)
    expect(settings.safeParse({ ...base, SLIDE_CURRENT_CLASSES: 'has space' }).success).toBe(false)
    const eleven = Array.from({ length: 11 }, (_, index) => `c${index}`).join(',')
    expect(settings.safeParse({ ...base, SLIDE_CURRENT_CLASSES: eleven }).success).toBe(false)
  })
})
