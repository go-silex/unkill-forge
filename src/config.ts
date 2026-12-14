import { z } from 'zod'
import type { Locale } from './i18n'
import type { ForcedScheme } from './scheme'
import {
  type Brand,
  checkSettings,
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
  })
  .superRefine(checkSettings)

export type Provider = ProviderSettings & { clientSecret: string }
export type Env = Record<string, unknown> & {
  DB: D1Database
  BLOBS: R2Bucket
  OAUTH_KV: KVNamespace
  COVER_BROWSER?: BrowserRun
}
export type Config = {
  name: string
  locale: Locale
  timeZone: string
  scheme?: ForcedScheme
  brand: Brand
  theme?: Fetcher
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

export function instanceConfiguration(env: Env): InstanceConfiguration | null {
  const cached = cache.get(env)
  if (cached !== undefined) return cached
  const parsed = vars.safeParse(env)
  let config: Config | null = null
  if (!parsed.success) {
    console.error('Invalid Forge configuration', settingsIssues(parsed.error))
  } else {
    const value = parsed.data
    const errors: string[] = []
    const providers: Provider[] = []
    for (const provider of value.AUTH_PROVIDERS) {
      const key = providerSecretName(provider.id)
      const result = secret.safeParse(env[key])
      if (result.success) providers.push({ ...provider, clientSecret: result.data })
      else errors.push(`${key}: required non-empty provider secret`)
    }
    if (errors.length) console.error('Invalid Forge configuration', errors)
    else
      config = {
        name: value.FORGE_NAME,
        locale: value.LOCALE,
        timeZone: value.TIMEZONE,
        brand: value.BRAND,
        theme: value.THEME,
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
        maxFilesPerArtefact: value.MAX_FILES_PER_ARTEFACT,
        maxBlobWritesPerCall: value.MAX_BLOB_WRITES_PER_CALL,
        maxInlineBytes: value.MAX_INLINE_BYTES,
        maxUploadBytes: value.MAX_UPLOAD_BYTES,
        revisionRetention: value.REVISION_RETENTION,
        slideCurrentClasses: value.SLIDE_CURRENT_CLASSES,
      }
  }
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
