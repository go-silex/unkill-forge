import { afterEach, describe, expect, it, vi } from 'vitest'
import { instanceConfiguration, validateConfiguration } from '../src/config'
import { configuredEnv, provider, setupStorage } from './http'

setupStorage()
afterEach(() => vi.restoreAllMocks())

const source = { id: 'team', type: 'oidc', label: 'Test team', issuer: provider.issuer, clientId: 'forge' }
const delegated = {
  mode: 'contextual-inherited',
  contractVersion: '3',
  instance: 'forge-example',
  application: 'https://app.example',
  identitySource: 'team',
}
const removed = (mode: string) =>
  `AUTHORITY.mode: "${mode}" is no longer supported; use "contextual-inherited" with contractVersion "3"`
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
  const env = delegatedEnv(overrides, entry)
  const result = validateConfiguration(env)
  const errors = 'errors' in result ? result.errors : []
  // What does not validate starts nothing, in either mode.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(instanceConfiguration(env) === null).toBe(errors.length > 0)
  return errors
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
    ['no contract version', { ...delegated, contractVersion: undefined }],
    ['another contract version', { ...delegated, contractVersion: '4' }],
    ['a numeric contract version', { ...delegated, contractVersion: 3 }],
    ['an unknown key', { ...delegated, externalSharing: false }],
    ['a list of modes', [delegated, { mode: 'standalone' }]],
  ])('rejects %s', (_, authority) => {
    expect(errorsOf({ AUTHORITY: JSON.stringify(authority) })).not.toEqual([])
  })

  // An installation made for a removed version must choose again: it never starts in another mode.
  it.each([
    ['as it was', { ...delegated, mode: 'delegated', contractVersion: undefined }],
    ['with the current version', { ...delegated, mode: 'delegated' }],
    ['alone', { mode: 'delegated' }],
  ])('refuses the removed version 1 mode %s and names the one to use', (_, authority) => {
    expect(errorsOf({ AUTHORITY: JSON.stringify(authority) })).toEqual([removed('delegated')])
  })

  it.each([
    ['both modes, delegated last', 'AUTHORITY', `{"mode":"standalone",${JSON.stringify(delegated).slice(1)}`],
    ['both modes, standalone last', 'AUTHORITY', '{"mode":"contextual-inherited","mode":"standalone"}'],
    [
      'an escaped second mode',
      'AUTHORITY',
      `{"m\\u006fde":"standalone",${JSON.stringify(delegated).slice(1)}`,
    ],
    ['two instances', 'AUTHORITY', `{"instance":"other", ${JSON.stringify(delegated).slice(1)}`],
    [
      'two issuers',
      'AUTH_PROVIDERS',
      `[{"issuer" : "https://a.example",${JSON.stringify([source]).slice(2)}`,
    ],
  ])('rejects %s in one setting', (_, key, value) => {
    expect(errorsOf({ [key]: value })).toEqual([`${key}: A key appears twice`])
  })

  it('reads a quoted key inside a value as text, and leaves standalone providers as they were', () => {
    expect(errorsOf({}, { ...source, label: 'The \\"id": key\\' })).toEqual([])
    const twice = `[{"label":"Old",${JSON.stringify([provider]).slice(2)}`
    expect(instanceConfiguration(configuredEnv({ AUTH_PROVIDERS: twice }))?.default.authority).toEqual({
      mode: 'standalone',
    })
  })

  it('requires the channel to the application in delegated mode only', () => {
    expect(errorsOf({ AUTHORITY_CHANNEL: undefined })).toEqual([
      'AUTHORITY_CHANNEL: delegated authority requires the mTLS binding to the application',
    ])
    const standalone = validateConfiguration(configuredEnv({ AUTHORITY_CHANNEL: channel }))
    expect('config' in standalone && standalone.config.authorityChannel).toBe(undefined)
  })

  it('starts a complete delegated configuration', () => {
    const config = instanceConfiguration(delegatedEnv())?.default
    if (!config) throw new Error('Expected a delegated configuration')
    expect(config.contractVersion).toBe('3')
    expect(config.externalSharing).toEqual({ restricted: false })
    expect(config.authority).toMatchObject({ ...delegated, mode: 'delegated' })
    // Omitted standalone defaults never open a local admission or group path.
    expect(config.allowManualGroups).toBe(false)
    expect(config.providers[0]).toMatchObject({ accessRequests: false, autoJoin: false })
    expect(config.adminEmails).toEqual([])
    expect(config.authorityChannel).toBe(channel)
  })

  describe('with a private channel', () => {
    const inherited = {
      ...delegated,
      service: 'example-authority',
      application: 'https://example-authority.invalid',
    }
    const service = (name: string) => ({
      ...inherited,
      service: name,
      application: `https://${name}.invalid`,
    })

    it.each(['example-authority', 'a', '7', 'a'.repeat(63)])('starts version 3 with service %s', (name) => {
      const config = instanceConfiguration(
        delegatedEnv({ AUTHORITY: JSON.stringify(service(name)) }),
      )?.default
      expect(config?.contractVersion).toBe('3')
      expect(config?.authority).toMatchObject({ service: name, application: `https://${name}.invalid` })
      expect(config?.authorityChannel).toBe(channel)
    })

    it.each([
      ['version 2', { ...inherited, mode: 'contextual', contractVersion: '2' }],
      ['standalone', { mode: 'standalone', service: 'example-authority' }],
      ['an empty service', service('')],
      ['a null service', { ...inherited, service: null }],
      ['an uppercase service', service('Example')],
      ['a service of two labels', service('example.authority')],
      ['a service that starts with a hyphen', service('-example')],
      ['a service that ends with a hyphen', service('example-')],
      ['a service of 64 characters', service('a'.repeat(64))],
      ['a service that ends with a line break', { ...inherited, service: 'example-authority\n' }],
      ['a public origin', { ...inherited, application: 'https://app.example' }],
      ['the origin of another service', { ...inherited, application: 'https://other.invalid' }],
      ['a trailing slash', { ...inherited, application: 'https://example-authority.invalid/' }],
      ['a port', { ...inherited, application: 'https://example-authority.invalid:8443' }],
    ])('refuses %s', (_, authority) => {
      expect(errorsOf({ AUTHORITY: JSON.stringify(authority) })).not.toEqual([])
    })

    it.each([undefined, {}, 'example-authority'])('does not start with the channel %j', (value) => {
      const errors = errorsOf({ AUTHORITY: JSON.stringify(inherited), AUTHORITY_CHANNEL: value })
      expect(errors).toEqual([expect.stringMatching(/^AUTHORITY_CHANNEL: /)])
    })
  })

  it.each([
    '{"restricted":false}',
    '{"restricted":true}',
    '{"restricted":true,"group":"sharing"}',
    '{"restricted":true,"restricted":false}',
  ])('rejects the binary sharing setting %s', (value) => {
    expect(errorsOf({ EXTERNAL_SHARING: value })).toEqual([
      'EXTERNAL_SHARING: Must be omitted under contract version 3',
    ])
  })

  describe('under contract version 2', () => {
    const contextual = { ...delegated, mode: 'contextual', contractVersion: '2' }
    const errorsOfContextual = (authority: object | string, overrides = {}) =>
      errorsOf({
        AUTHORITY: typeof authority === 'string' ? authority : JSON.stringify(authority),
        ...overrides,
      })

    it('starts a complete contextual configuration', () => {
      const config = instanceConfiguration(delegatedEnv({ AUTHORITY: JSON.stringify(contextual) }))?.default
      expect(config?.contractVersion).toBe('2')
      expect(config?.authority).toMatchObject({ ...contextual, mode: 'delegated' })
      expect(config?.authorityChannel).toBe(channel)
      expect(config?.allowManualGroups).toBe(false)
      expect(config?.providers[0]).toMatchObject({ accessRequests: false, autoJoin: false })
    })

    it.each([
      ['no version', { ...contextual, contractVersion: undefined }],
      ['version 1', { ...contextual, contractVersion: '1' }],
      ['a later version', { ...contextual, contractVersion: '3' }],
      ['a numeric version', { ...contextual, contractVersion: 2 }],
      ['several versions', { ...contextual, contractVersion: ['1', '2'] }],
      ['no mode', { ...contextual, mode: undefined }],
      ['no instance', { ...contextual, instance: undefined }],
      ['an unknown key', { ...contextual, externalSharing: false }],
    ])('rejects %s', (_, authority) => {
      expect(errorsOfContextual(authority)).toEqual([expect.stringMatching(/^AUTHORITY/)])
    })

    it.each([
      ['two versions', `{"contractVersion":"1",${JSON.stringify(contextual).slice(1)}`],
      ['two modes', `{"mode":"delegated",${JSON.stringify(contextual).slice(1)}`],
    ])('rejects %s in one setting', (_, authority) => {
      expect(errorsOfContextual(authority)).toEqual(['AUTHORITY: A key appears twice'])
    })

    it.each([
      '{"restricted":false}',
      '{"restricted":true}',
      '{"restricted":true,"group":"sharing"}',
      '{"restricted":true,"restricted":false}',
    ])('rejects the binary sharing setting %s', (value) => {
      expect(errorsOfContextual(contextual, { EXTERNAL_SHARING: value })).toEqual([
        'EXTERNAL_SHARING: Must be omitted under contract version 2',
      ])
    })
  })

  it('accepts explicit values that agree with delegated mode', () => {
    expect(errorsOf({ ALLOW_MANUAL_GROUPS: 'false' }, { ...source, accessRequests: false })).toEqual([])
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
