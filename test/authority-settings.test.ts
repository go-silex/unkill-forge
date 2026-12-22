import { describe, expect, it, vi } from 'vitest'
import { instanceConfiguration, validateConfiguration } from '../src/config'
import { configuredEnv, provider, runtime, setupStorage } from './http'

setupStorage()

const source = { id: 'team', type: 'oidc', label: 'Test team', issuer: provider.issuer, clientId: 'forge' }
const delegated = {
  mode: 'delegated',
  instance: 'forge-example',
  application: 'https://app.example',
  identitySource: 'team',
}
// A synthetic stand-in for the mTLS binding; nothing here reaches an application.
const channel = { fetch: () => Promise.reject(new Error('No application in tests')) }
const delegatedEnv = (overrides: Record<string, unknown> = {}, entry: object = source) =>
  configuredEnv({
    ADMIN_EMAILS: '',
    AUTH_PROVIDERS: JSON.stringify([entry]),
    AUTHORITY: JSON.stringify(delegated),
    AUTHORITY_CHANNEL: channel,
    ...overrides,
  })
const errorsOf = (overrides: Record<string, unknown> = {}, entry?: object) => {
  const result = validateConfiguration(delegatedEnv(overrides, entry))
  return 'errors' in result ? result.errors : []
}

describe('authority mode', () => {
  it.each([
    ['omitted', {}],
    ['explicitly standalone', { AUTHORITY: JSON.stringify({ mode: 'standalone' }) }],
  ])('keeps %s configuration standalone with its local sources of rights', (_, overrides) => {
    const config = instanceConfiguration(configuredEnv(overrides))?.default
    expect(config?.authority).toEqual({ mode: 'standalone' })
    expect(config?.adminEmails).toEqual(['owner@example.test'])
    expect(config?.allowManualGroups).toBe(true)
    expect(config?.providers[0]).toMatchObject({ autoJoin: true, accessRequests: true })
  })

  it.each([
    ['a missing mode', {}],
    ['an unknown mode', { mode: 'hybrid' }],
    ['delegated inputs on standalone', { mode: 'standalone', instance: 'forge-example' }],
    ['a missing instance', { ...delegated, instance: undefined }],
    ['a malformed instance', { ...delegated, instance: 'Forge_Example' }],
    ['a missing application', { ...delegated, application: undefined }],
    ['an application that is not an HTTPS origin', { ...delegated, application: 'https://app.example/api' }],
    ['a missing identity source', { ...delegated, identitySource: undefined }],
  ])('rejects %s', (_, authority) => {
    expect(errorsOf({ AUTHORITY: JSON.stringify(authority) })).not.toEqual([])
  })

  it('requires the channel to the application in delegated mode only', () => {
    expect(errorsOf({ AUTHORITY_CHANNEL: undefined })).toEqual([
      'AUTHORITY_CHANNEL: delegated authority requires the mTLS binding to the application',
    ])
    const standalone = validateConfiguration(configuredEnv({ AUTHORITY_CHANNEL: channel }))
    expect('config' in standalone && standalone.config.authorityChannel).toBe(undefined)
  })

  it('validates a complete delegated configuration but refuses to start it', async () => {
    const result = validateConfiguration(delegatedEnv())
    if (!('config' in result)) throw new Error(`Expected a valid configuration: ${result.errors}`)
    expect(result.config.authority).toEqual(delegated)
    // Omitted standalone defaults never open a local admission or group path.
    expect(result.config.allowManualGroups).toBe(false)
    expect(result.config.providers[0]).toMatchObject({ accessRequests: false, autoJoin: false })
    expect(result.config.adminEmails).toEqual([])
    expect(result.config.authorityChannel).toBe(channel)

    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(instanceConfiguration(delegatedEnv())).toBeNull()
    expect(log).toHaveBeenCalledWith('Forge cannot start', [
      'AUTHORITY: delegated mode is not available in this release',
    ])
    const response = await runtime({
      ADMIN_EMAILS: '',
      AUTH_PROVIDERS: JSON.stringify([source]),
      AUTHORITY: JSON.stringify(delegated),
    })('/login')
    expect(response.status).toBe(503)
  })

  it('accepts explicit values that agree with delegated mode', () => {
    expect(errorsOf({ ALLOW_MANUAL_GROUPS: 'false' }, { ...source, accessRequests: false })).toEqual([])
    expect(errorsOf({ EXTERNAL_SHARING: JSON.stringify({ restricted: true }) })).toEqual([])
  })
})

describe('external sharing setting', () => {
  const parsed = (value?: string) => {
    const result = validateConfiguration(
      configuredEnv(value === undefined ? {} : { EXTERNAL_SHARING: value }),
    )
    return 'config' in result ? result.config.externalSharing : result.errors
  }

  it('is off when omitted and names at most one standalone group', () => {
    expect(parsed()).toEqual({ restricted: false })
    expect(parsed('{"restricted":true}')).toEqual({ restricted: true })
    expect(parsed('{"restricted":true,"group":"sharing"}')).toEqual({ restricted: true, group: 'sharing' })
  })

  it.each([
    ['a group while off', '{"restricted":false,"group":"sharing"}'],
    ['an empty group', '{"restricted":true,"group":" "}'],
    ['several groups', '{"restricted":true,"group":["a","b"]}'],
    ['an unknown key', '{"restricted":true,"allow":["owner"]}'],
    ['a string flag', '{"restricted":"true"}'],
    ['malformed JSON', 'true'],
  ])('rejects %s', (_, value) => {
    expect(parsed(value)).toEqual(expect.arrayContaining([expect.stringMatching(/^EXTERNAL_SHARING/)]))
  })

  it.each([
    [
      'two sign-in providers',
      { AUTH_PROVIDERS: JSON.stringify([source, { ...source, id: 'other' }]) },
      ['AUTH_PROVIDERS: Delegated authority requires exactly one sign-in provider'],
    ],
    [
      'a GitHub sign-in',
      {
        AUTH_PROVIDERS: JSON.stringify([{ id: 'team', type: 'github', label: 'GitHub', clientId: 'forge' }]),
      },
      ['AUTHORITY.identitySource: Delegated authority must name the configured OIDC provider'],
    ],
    [
      'another identity source',
      { AUTHORITY: JSON.stringify({ ...delegated, identitySource: 'other' }) },
      ['AUTHORITY.identitySource: Delegated authority must name the configured OIDC provider'],
    ],
    [
      'Forge as its own application',
      { AUTHORITY: JSON.stringify({ ...delegated, application: 'https://manage.forge.example' }) },
      ['AUTHORITY.application: The application must not be a Forge origin'],
    ],
    [
      'administrator emails',
      { ADMIN_EMAILS: 'owner@example.test' },
      ['ADMIN_EMAILS: Must be empty in delegated mode'],
    ],
    [
      'manual groups',
      { ALLOW_MANUAL_GROUPS: 'true' },
      ['ALLOW_MANUAL_GROUPS: Must be omitted or false in delegated mode'],
    ],
    [
      'a local external-sharing group',
      { EXTERNAL_SHARING: JSON.stringify({ restricted: true, group: 'sharing' }) },
      ['EXTERNAL_SHARING.group: Not allowed in delegated mode'],
    ],
  ])('rejects %s', (_, overrides, expected) => {
    expect(errorsOf(overrides)).toEqual(expected)
  })

  it.each([
    ['autoJoin', { autoJoin: true }],
    ['accessRequests', { accessRequests: true }],
    ['internal', { internal: { domains: ['example.test'] } }],
    ['directorySync', { directorySync: true }],
    [
      'bootstrapAdmin',
      {
        bootstrapAdmin: true,
        accessRequests: false,
        requireClaims: { sub: 'admin-1', email: 'admin@example.test', email_verified: true },
      },
    ],
    [
      'workspaceAdmins',
      {
        issuer: 'https://accounts.google.com',
        accessRequests: false,
        workspaceAdmins: [{ email: 'admin@example.test', hd: 'example.test' }],
      },
    ],
  ])('rejects the local source of rights %s', (key, settings) => {
    expect(errorsOf({}, { ...source, ...settings })).toEqual([
      `AUTH_PROVIDERS.0.${key}: Not allowed in delegated mode`,
    ])
  })
})
