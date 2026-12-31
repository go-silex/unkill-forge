import { describe, expect, it } from 'vitest'
import { type Env, instanceConfiguration } from '../src/config'
import { checkSettings, settings, settingsIssues } from '../src/settings'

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
    expect(parsed.data?.AUTH_PROVIDERS[0]).toMatchObject({
      autoJoin: false,
      accessRequests: true,
      directorySync: false,
    })
    expect(parsed.data?.AUTH_PROVIDERS[0]).not.toHaveProperty('internal')
    expect(parsed.data?.AUTH_PROVIDERS[0]).not.toHaveProperty('groupsClaim')
  })

  it('accepts domain and claim rules with strict booleans', () => {
    const domains = parseProvider({ internal: { domains: ['Example.COM'] }, autoJoin: true })
    expect(domains.data?.AUTH_PROVIDERS[0]).toMatchObject({
      internal: { domains: ['example.com'] },
      autoJoin: true,
    })
    const claim = parseProvider({ internal: { claim: 'staff' }, directorySync: true, accessRequests: false })
    expect(claim.data?.AUTH_PROVIDERS[0]).toMatchObject({
      internal: { claim: 'staff' },
      directorySync: true,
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

  it.each([{ autoJoin: 'true' }, { accessRequests: 1 }, { groupsClaim: 'teams' }, { directorySync: 'true' }])(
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

describe('nominative OIDC bootstrap settings', () => {
  const claims = { sub: 'designated', email: 'designated@example.test', email_verified: true }
  const nominated = { ...oidc, bootstrapAdmin: true, requireClaims: claims, accessRequests: false }
  const parse = (providers: unknown[], adminEmails = '') =>
    settings.superRefine(checkSettings).safeParse({
      FORGE_NAME: 'Test Forge',
      READ_ORIGIN: 'https://forge.example.com',
      MANAGE_ORIGIN: 'https://manage.forge.example.com',
      ADMIN_EMAILS: adminEmails,
      AUTH_PROVIDERS: JSON.stringify(providers),
    })

  it('accepts distinct exact subjects for the same issuer and client, with optional extra restrictions', () => {
    const second = {
      ...nominated,
      id: 'alternate',
      requireClaims: { ...claims, sub: 'other', email: 'other@example.test', workforce: true },
    }
    expect(parse([nominated, second]).success).toBe(true)
  })

  it.each([
    undefined,
    { email: claims.email, email_verified: true },
    { ...claims, sub: ' ' },
    { ...claims, sub: [claims.sub] },
    { ...claims, email: undefined },
    { ...claims, email: 'not-an-email' },
    { ...claims, email_verified: undefined },
    { ...claims, email_verified: false },
    { ...claims, email_verified: 'true' },
  ])('refuses incomplete or inexact nomination claims (%j) without echoing claim values', (requireClaims) => {
    const result = parse([{ ...nominated, requireClaims }])
    expect(result.error && settingsIssues(result.error)).toEqual([
      'AUTH_PROVIDERS.0.requireClaims: bootstrapAdmin requires an exact sub, email, and email_verified: true',
    ])
  })

  it.each([{ accessRequests: undefined }, { accessRequests: true }, { autoJoin: true }])(
    'refuses a nomination on a route with open admission rules (%j)',
    (options) => expect(parse([{ ...nominated, ...options }]).success).toBe(false),
  )

  it('rejects duplicate nominations even under different provider IDs', () => {
    const result = parse([nominated, { ...nominated, id: 'alternate' }])
    expect(result.error && settingsIssues(result.error)).toEqual([
      'AUTH_PROVIDERS.1.bootstrapAdmin: Duplicate OIDC administrator nomination',
    ])
  })

  it.each(['https://ID.EXAMPLE.COM', 'https://id.example.com:443/', 'https://id.example.com/a/..'])(
    'rejects duplicate nominations with equivalent issuer %s',
    (issuer) => {
      const result = parse([nominated, { ...nominated, id: 'alternate', issuer }])
      expect(result.error && settingsIssues(result.error)).toEqual([
        'AUTH_PROVIDERS.1.bootstrapAdmin: Duplicate OIDC administrator nomination',
      ])
    },
  )

  it('rejects mixed bootstrap modes without echoing the legacy address', () => {
    const result = parse([oidc, { ...nominated, id: 'alternate' }], 'legacy-owner@example.test')
    expect(result.error && settingsIssues(result.error)).toEqual([
      'ADMIN_EMAILS: ADMIN_EMAILS must be empty when an OIDC provider sets bootstrapAdmin',
    ])
  })

  it('rejects bootstrapAdmin on GitHub and non-boolean OIDC switches', () => {
    const { id, label, clientId } = oidc
    expect(parse([{ id, label, clientId, type: 'github', bootstrapAdmin: true }]).success).toBe(false)
    expect(parse([{ ...nominated, bootstrapAdmin: 'true' }]).success).toBe(false)
  })
})

describe('Google Workspace administrator settings', () => {
  const admin = { email: 'admin@example.test', hd: 'example.test' }
  const route = {
    ...oidc,
    issuer: 'https://accounts.google.com',
    workspaceAdmins: [admin],
    accessRequests: false,
  }
  const parse = (providers: unknown[], adminEmails = '') =>
    settings.superRefine(checkSettings).safeParse({
      FORGE_NAME: 'Test Forge',
      READ_ORIGIN: 'https://forge.example.com',
      MANAGE_ORIGIN: 'https://manage.forge.example.com',
      ADMIN_EMAILS: adminEmails,
      AUTH_PROVIDERS: JSON.stringify(providers),
    })

  it('accepts exact administrator pairs and preserves their configured spelling', () => {
    const admins = [admin, { email: 'Other@example.test', hd: 'Example.test' }]
    expect(parse([{ ...route, workspaceAdmins: admins }]).data?.AUTH_PROVIDERS[0]).toMatchObject({
      workspaceAdmins: admins,
      autoJoin: false,
      accessRequests: false,
    })
  })

  it.each([
    { workspaceAdmins: [] },
    { workspaceAdmins: [{ email: 'invalid', hd: 'example.test' }] },
    { workspaceAdmins: [{ email: 'admin@example.test', hd: 'https://example.test' }] },
    { workspaceAdmins: [{ ...admin, extra: true }] },
    { workspaceAdmins: [admin, { ...admin, email: 'ADMIN@example.test' }] },
  ])('rejects invalid or duplicate administrator pairs %j', (options) => {
    expect(parse([{ ...route, ...options }]).success).toBe(false)
  })

  it.each([
    { issuer: 'https://accounts.google.com/' },
    { issuer: 'https://id.example.com' },
    { autoJoin: true },
    { accessRequests: true },
    { accessRequests: undefined },
    { bootstrapAdmin: true },
    { internal: { domains: ['example.test'] } },
    { directorySync: true },
  ])('rejects incompatible route options %j', (options) => {
    expect(parse([{ ...route, ...options }]).success).toBe(false)
  })

  it('requires a sole provider and no legacy administrators', () => {
    expect(parse([route, { ...oidc, id: 'other' }]).success).toBe(false)
    const result = parse([route], 'legacy@example.test')
    expect(result.error && settingsIssues(result.error)).toEqual([
      'ADMIN_EMAILS: ADMIN_EMAILS must be empty when an OIDC provider sets workspaceAdmins',
    ])
  })
})

describe('catalogue facets', () => {
  const base = {
    FORGE_NAME: 'Test Forge',
    READ_ORIGIN: 'https://forge.example.com',
    MANAGE_ORIGIN: 'https://manage.forge.example.com',
    ADMIN_EMAILS: 'admin@example.test',
    AUTH_PROVIDERS: JSON.stringify([{ ...oidc }]),
  }
  const facet = (prefix: string) => ({ prefix, label: { en: ' Client ', fr: ' Clientèle ' } })
  const parse = (value: unknown) => settings.safeParse({ ...base, CATALOGUE_FACETS: value })

  it('defaults to no families and preserves order and trimmed localized labels', () => {
    expect(settings.safeParse(base).data?.CATALOGUE_FACETS).toEqual([])
    expect(parse(JSON.stringify([facet('client-'), facet('type-')])).data?.CATALOGUE_FACETS).toEqual([
      { prefix: 'client-', label: { en: 'Client', fr: 'Clientèle' } },
      { prefix: 'type-', label: { en: 'Client', fr: 'Clientèle' } },
    ])
    expect(parse(JSON.stringify(Array.from({ length: 10 }, (_, index) => facet(`${index}-`)))).success).toBe(
      true,
    )
  })

  it('exposes configured families to both runtime locales', () => {
    const env = {
      ...base,
      CATALOGUE_FACETS: JSON.stringify([facet('client-')]),
      FORGE_COOKIE_KEY: 'c'.repeat(32),
      FORGE_SEAL_KEY: 's'.repeat(32),
      AUTH_TEAM_CLIENT_SECRET: 'secret',
      DB: { prepare() {} },
      BLOBS: { get() {}, put() {} },
      OAUTH_KV: { get() {} },
    } as unknown as Env
    const configs = instanceConfiguration(env)
    const expected = [{ prefix: 'client-', label: { en: 'Client', fr: 'Clientèle' } }]
    expect(configs?.default.catalogueFacets).toEqual(expected)
    expect(configs?.locales.en.catalogueFacets).toEqual(expected)
    expect(configs?.locales.fr.catalogueFacets).toEqual(expected)
  })

  it.each([
    '{',
    '{}',
    'null',
    JSON.stringify([facet('')]),
    JSON.stringify([facet('-client')]),
    JSON.stringify([facet('Client-')]),
    JSON.stringify([facet('a'.repeat(32))]),
    JSON.stringify([facet('client_')]),
    JSON.stringify([facet('client\n')]),
    JSON.stringify([facet('client-'), facet('client-')]),
    JSON.stringify([facet('client-'), facet('client-acme')]),
    JSON.stringify([facet('client-acme'), facet('client-')]),
    JSON.stringify(Array.from({ length: 11 }, (_, index) => facet(`${index}-`))),
    JSON.stringify([{ prefix: 'client-', label: { en: 'Client', fr: ' ' } }]),
    JSON.stringify([{ prefix: 'client-', label: { en: 'x'.repeat(41), fr: 'Client' } }]),
    JSON.stringify([{ prefix: 'client-', label: { en: 'Client' } }]),
    JSON.stringify([{ ...facet('client-'), extra: true }]),
    JSON.stringify([{ ...facet('client-'), folders: 'yes' }]),
    JSON.stringify([
      { ...facet('client-'), folders: true },
      facet('type-'),
      { ...facet('team-'), folders: true },
    ]),
  ])('rejects invalid facet configuration %s', (value) => {
    expect(parse(value).success).toBe(false)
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
