import { describe, expect, it, vi } from 'vitest'
import { type Env, instanceConfiguration } from '../src/config'
import { settings } from '../src/settings'

const oidc = {
  type: 'oidc',
  id: 'team-one',
  label: 'Team',
  issuer: 'https://id.example.test',
  clientId: 'client',
}
const base = {
  FORGE_NAME: 'Test Forge',
  READ_ORIGIN: 'https://forge.example.com',
  MANAGE_ORIGIN: 'https://manage.forge.example.com',
  ADMIN_EMAILS: '',
  AUTH_PROVIDERS: JSON.stringify([oidc]),
}
const runtime = (overrides: Record<string, unknown> = {}) =>
  ({
    ...base,
    AUTH_PROVIDERS: JSON.stringify([{ ...oidc, directorySync: true }]),
    AUTH_TEAM_ONE_CLIENT_SECRET: 'test',
    FORGE_COOKIE_KEY: 'c'.repeat(32),
    FORGE_SEAL_KEY: 's'.repeat(32),
    DB: { prepare() {} },
    BLOBS: { get() {}, put() {} },
    OAUTH_KV: { get() {} },
    ...overrides,
  }) as unknown as Env

describe('directory settings', () => {
  it('rejects removed claims, unsupported providers, bootstrap mode and oversized IDs', () => {
    const parse = (provider: object) =>
      settings.safeParse({ ...base, AUTH_PROVIDERS: JSON.stringify([provider]) })
    expect(parse({ ...oidc, groupsClaim: 'groups' }).success).toBe(false)
    expect(parse({ ...oidc, type: 'github', directorySync: true }).success).toBe(false)
    expect(
      parse({
        ...oidc,
        directorySync: true,
        bootstrapAdmin: true,
        accessRequests: false,
        requireClaims: { sub: 'one', email: 'admin@example.test', email_verified: true },
      }).success,
    ).toBe(false)
    expect(parse({ ...oidc, id: 'x'.repeat(65), directorySync: true }).success).toBe(false)
    expect(parse({ ...oidc, id: 'x'.repeat(64), directorySync: true }).success).toBe(true)
    expect(parse({ ...oidc, id: 'x'.repeat(65) }).success).toBe(true)
    expect(parse({ type: 'github', id: 'x'.repeat(65), label: 'GitHub', clientId: 'client' }).success).toBe(
      true,
    )
    expect(
      settings.safeParse({ ...base, AUTH_PROVIDERS: JSON.stringify([oidc, { ...oidc, id: 'team_one' }]) })
        .success,
    ).toBe(false)
  })

  it('requires transportable current and previous bearer values without logging them', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const primary = 'a'.repeat(32)
    const previous = 'b'.repeat(32)
    try {
      expect(instanceConfiguration(runtime())).toBeNull()
      for (const invalid of ['a'.repeat(31), `has space ${primary}`, `comma,${primary}`, 'é'.repeat(32)]) {
        expect(instanceConfiguration(runtime({ DIRECTORY_TEAM_ONE_TOKEN: invalid }))).toBeNull()
        expect(
          instanceConfiguration(
            runtime({ DIRECTORY_TEAM_ONE_TOKEN: primary, DIRECTORY_TEAM_ONE_TOKEN_PREVIOUS: invalid }),
          ),
        ).toBeNull()
        expect(JSON.stringify(log.mock.calls)).not.toContain(invalid)
      }
      const config = instanceConfiguration(
        runtime({ DIRECTORY_TEAM_ONE_TOKEN: primary, DIRECTORY_TEAM_ONE_TOKEN_PREVIOUS: previous }),
      )
      expect(config?.default.providers[0]).toMatchObject({
        directoryToken: primary,
        directoryTokenPrevious: previous,
      })
    } finally {
      log.mockRestore()
    }
  })

  it('rejects a previous token shared with another provider without logging the secret', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const duplicated = 'shared-secret-fixture'.repeat(2)
    try {
      expect(
        instanceConfiguration(
          runtime({
            AUTH_PROVIDERS: JSON.stringify([
              { ...oidc, directorySync: true },
              { ...oidc, id: 'team-two', directorySync: true },
            ]),
            AUTH_TEAM_TWO_CLIENT_SECRET: 'test',
            DIRECTORY_TEAM_ONE_TOKEN: 'a'.repeat(32),
            DIRECTORY_TEAM_ONE_TOKEN_PREVIOUS: duplicated,
            DIRECTORY_TEAM_TWO_TOKEN: duplicated,
          }),
        ),
      ).toBeNull()
      expect(log).toHaveBeenCalledWith('Invalid Forge configuration', [
        'DIRECTORY_TEAM_TWO_TOKEN: directory secrets must not be shared across providers',
      ])
      expect(JSON.stringify(log.mock.calls)).not.toContain(duplicated)
    } finally {
      log.mockRestore()
    }
  })

  it('defaults group kinds and manual creation and exposes configured values in both locales', () => {
    const defaults = instanceConfiguration(runtime({ AUTH_PROVIDERS: JSON.stringify([oidc]) }))
    expect(defaults?.default.groupKinds).toEqual([])
    expect(defaults?.default.allowManualGroups).toBe(true)
    const kinds = [{ id: 'unit', label: { en: ' Unit ', fr: ' Unité ' } }]
    const config = instanceConfiguration(
      runtime({
        DIRECTORY_TEAM_ONE_TOKEN: 'x'.repeat(32),
        GROUP_KINDS: JSON.stringify(kinds),
        ALLOW_MANUAL_GROUPS: 'false',
      }),
    )
    expect(config?.locales.fr.groupKinds).toEqual([{ id: 'unit', label: { en: 'Unit', fr: 'Unité' } }])
    expect(config?.locales.en.allowManualGroups).toBe(false)
  })

  it('rejects invalid group kinds and boolean values', () => {
    const kind = { id: 'unit', label: { en: 'Unit', fr: 'Unité' } }
    for (const kinds of [
      [kind, kind],
      [{ ...kind, id: '-unit' }],
      [{ ...kind, id: 'unit-' }],
      [{ ...kind, id: 'a'.repeat(33) }],
      [{ ...kind, id: 'unit\n' }],
      [{ ...kind, label: { en: ' ', fr: 'Unité' } }],
      [{ ...kind, extra: true }],
      Array.from({ length: 21 }, (_, i) => ({ ...kind, id: `unit-${i}` })),
    ])
      expect(settings.safeParse({ ...base, GROUP_KINDS: JSON.stringify(kinds) }).success).toBe(false)
    expect(settings.safeParse({ ...base, ALLOW_MANUAL_GROUPS: 'yes' }).success).toBe(false)
  })
})
