import { z } from 'zod'
import { checkAuthority } from './authority'
import type { ContractVersion } from './core/actor-confirmation'
import { directoryTokenPattern } from './directory-token'
import type { Locale } from './i18n'
import { directoryTokenSecretName } from './provider-settings'
import type { ForcedScheme } from './scheme'
import {
  type Authority,
  type Brand,
  checkSettings,
  type ExternalSharing,
  type ProviderSettings,
  providerSecretName,
  settings,
  settingsIssues,
} from './settings'

const vars = settings
  .extend({
    FORGE_COOKIE_KEY: z.string().min(32),
    FORGE_SEAL_KEY: z.string().min(32),
    DB: z.custom<D1Database>(
      (value) => typeof (value as D1Database | undefined)?.prepare === 'function',
      'Missing D1 binding',
    ),
    BLOBS: z.custom<R2Bucket>(
      (value) =>
        typeof (value as R2Bucket | undefined)?.get === 'function' &&
        typeof (value as R2Bucket | undefined)?.put === 'function',
      'Missing R2 binding',
    ),
    OAUTH_KV: z.custom<KVNamespace>(
      (value) => typeof (value as KVNamespace | undefined)?.get === 'function',
      'Missing KV binding',
    ),
    THEME: z
      .custom<Fetcher>((value) => typeof (value as Fetcher | undefined)?.fetch === 'function')
      .optional(),
    // The channel to the application (ADR-0002 §2, §9): the Workers mTLS certificate binding or, when
    // `AUTHORITY` names a `service`, its Service binding. Only `scripts/deploy.ts` can tell which it is.
    AUTHORITY_CHANNEL: z
      .custom<Fetcher>((value) => typeof (value as Fetcher | undefined)?.fetch === 'function')
      .optional(),
  })
  .superRefine(checkSettings)

export type Provider = ProviderSettings & {
  clientSecret: string
  directoryToken?: string
  directoryTokenPrevious?: string
}
export type Env = Record<string, unknown> & {
  DB: D1Database
  BLOBS: R2Bucket
  OAUTH_KV: KVNamespace
  COVER_BROWSER?: BrowserRun
}
export type Config = {
  authority: Authority
  // The one contract version delegated mode speaks, fixed by `AUTHORITY`. Absent standalone.
  contractVersion?: ContractVersion
  externalSharing: ExternalSharing
  name: string
  locale: Locale
  timeZone: string
  scheme?: ForcedScheme
  brand: Brand
  theme?: Fetcher
  // Present exactly in delegated mode: the only channel of actor lookups.
  authorityChannel?: Pick<Fetcher, 'fetch'>
  manageNavigation: z.output<typeof settings>['MANAGE_NAVIGATION']
  publicGalleryLayout: z.output<typeof settings>['PUBLIC_GALLERY_LAYOUT']
  readOrigin: string
  manageOrigin: string
  shortOrigin?: string
  adminEmails: string[]
  providers: Provider[]
  cookieKey: string
  sealKey: string
  mcpAllowedOrigins: string[]
  allowDcr: boolean
  publicIndex: boolean
  allowIndexing: boolean
  catalogueFacets: { prefix: string; label: Record<Locale, string> }[]
  groupKinds: z.output<typeof settings>['GROUP_KINDS']
  allowManualGroups: boolean
  maxFilesPerArtefact: number
  maxBlobWritesPerCall: number
  maxInlineBytes: number
  maxUploadBytes: number
  revisionRetention: number
  slideCurrentClasses: string[]
}
export type Runtime = {
  config: Config
  env: Env
  onRevisionCommitted?: (artefactId: string, revision: number) => void
}

export type InstanceConfiguration = { default: Config; locales: Record<Locale, Config> }
const cache = new WeakMap<Env, InstanceConfiguration | null>()
const secret = z.string().min(1)

// The only admission of a configuration, standalone or delegated: one that is not complete and
// consistent starts nothing, and never falls back to the other mode.
export function validateConfiguration(env: Env): { config: Config } | { errors: string[] } {
  const parsed = vars.superRefine((value, ctx) => checkAuthority(value, env, ctx)).safeParse(env)
  if (!parsed.success) return { errors: settingsIssues(parsed.error) }
  const value = parsed.data
  const delegated = value.AUTHORITY.mode === 'delegated'
  const errors: string[] = []
  if (delegated && !value.AUTHORITY_CHANNEL) {
    const binding = 'service' in value.AUTHORITY ? 'Service' : 'mTLS'
    errors.push(`AUTHORITY_CHANNEL: delegated authority requires the ${binding} binding to the application`)
  }
  const providers: Provider[] = []
  const tokenOwners = new Map<string, string>()
  for (const provider of value.AUTH_PROVIDERS) {
    const key = providerSecretName(provider.id)
    const result = secret.safeParse(env[key])
    if (!result.success) {
      errors.push(`${key}: required non-empty provider secret`)
      continue
    }
    let directoryToken: string | undefined
    let directoryTokenPrevious: string | undefined
    if (provider.type === 'oidc' && provider.directorySync) {
      const prefix = directoryTokenSecretName(provider.id)
      const valid = (value: unknown): value is string =>
        typeof value === 'string' && value.length >= 32 && directoryTokenPattern.test(value)
      const tokenRequirement = 'expected a bearer token of at least 32 ASCII characters'
      if (valid(env[prefix])) directoryToken = env[prefix]
      else errors.push(`${prefix}: ${tokenRequirement}`)
      const previous = `${prefix}_PREVIOUS`
      if (env[previous] !== undefined) {
        if (valid(env[previous])) directoryTokenPrevious = env[previous]
        else errors.push(`${previous}: ${tokenRequirement}`)
      }
      // A bearer value shared by two providers cannot prove which provider sent it.
      for (const [name, token] of [
        [prefix, directoryToken],
        [previous, directoryTokenPrevious],
      ] as const) {
        if (token === undefined) continue
        const owner = tokenOwners.get(token)
        if (owner !== undefined && owner !== provider.id)
          errors.push(`${name}: directory secrets must not be shared across providers`)
        else tokenOwners.set(token, provider.id)
      }
    }
    // In delegated mode an omitted standalone default never opens a local admission path.
    const effective =
      delegated && provider.type === 'oidc' ? { ...provider, accessRequests: false } : provider
    providers.push({ ...effective, clientSecret: result.data, directoryToken, directoryTokenPrevious })
  }
  if (errors.length) return { errors }
  return {
    config: {
      authority: value.AUTHORITY,
      contractVersion: 'contractVersion' in value.AUTHORITY ? value.AUTHORITY.contractVersion : undefined,
      externalSharing: value.EXTERNAL_SHARING,
      name: value.FORGE_NAME,
      locale: value.LOCALE,
      timeZone: value.TIMEZONE,
      brand: value.BRAND,
      theme: value.THEME,
      ...(delegated && { authorityChannel: value.AUTHORITY_CHANNEL }),
      manageNavigation: value.MANAGE_NAVIGATION,
      publicGalleryLayout: value.PUBLIC_GALLERY_LAYOUT,
      readOrigin: value.READ_ORIGIN,
      manageOrigin: value.MANAGE_ORIGIN,
      shortOrigin: value.SHORT_ORIGIN,
      adminEmails: value.ADMIN_EMAILS,
      providers,
      cookieKey: value.FORGE_COOKIE_KEY,
      sealKey: value.FORGE_SEAL_KEY,
      mcpAllowedOrigins: value.MCP_ALLOWED_ORIGINS,
      allowDcr: value.ALLOW_DCR,
      publicIndex: value.PUBLIC_INDEX,
      allowIndexing: value.ALLOW_INDEXING,
      catalogueFacets: value.CATALOGUE_FACETS,
      groupKinds: value.GROUP_KINDS,
      allowManualGroups: value.ALLOW_MANUAL_GROUPS && !delegated,
      maxFilesPerArtefact: value.MAX_FILES_PER_ARTEFACT,
      maxBlobWritesPerCall: value.MAX_BLOB_WRITES_PER_CALL,
      maxInlineBytes: value.MAX_INLINE_BYTES,
      maxUploadBytes: value.MAX_UPLOAD_BYTES,
      revisionRetention: value.REVISION_RETENTION,
      slideCurrentClasses: value.SLIDE_CURRENT_CLASSES,
    },
  }
}

export function instanceConfiguration(env: Env): InstanceConfiguration | null {
  const cached = cache.get(env)
  if (cached !== undefined) return cached
  const result = validateConfiguration(env)
  let config: Config | null = null
  if ('errors' in result) console.error('Invalid Forge configuration', result.errors)
  else config = result.config
  const instance: InstanceConfiguration | null = config && {
    default: config,
    locales: {
      en: config.locale === 'en' ? config : { ...config, locale: 'en' },
      fr: config.locale === 'fr' ? config : { ...config, locale: 'fr' },
    },
  }
  cache.set(env, instance)
  return instance
}

export function configuration(env: Env): Config | null {
  return instanceConfiguration(env)?.default ?? null
}
