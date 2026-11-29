import { z } from 'zod'
import { accent } from '../brand/defaults'
import type { Locale } from './i18n'
import type { ForcedScheme } from './scheme'

const mark = z
  .string()
  .regex(/^[a-z0-9-]+\.(?:svg|png)$/)
  .optional()

const brand = z.strictObject({
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default(accent),
  landingText: z.string().trim().min(1).max(500).optional(),
  label: z.string().trim().min(1).max(40).optional(),
  logo: mark,
  favicon: mark,
  schemeChoice: z.boolean().optional(),
})

const origin = z
  .url({ protocol: /^https$/ })
  .refine((value) => URL.parse(value)?.origin === value, 'Expected a canonical HTTPS origin')
const issuer = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password && !url.search && !url.hash
}, 'Expected an HTTPS issuer URL without credentials, query or fragment')
const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean),
)
const parseJson = z.string().transform((value, ctx): unknown => {
  try {
    return JSON.parse(value)
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Expected valid JSON' })
    return z.NEVER
  }
})
const providerBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  label: z.string().trim().min(1),
  clientId: z.string().min(1),
  sessionMaxHours: z.number().positive().max(8_760).default(8),
}
const scopes = z.array(z.string().regex(/^[^\s]+$/))
const providersSchema = z
  .array(
    z.discriminatedUnion('type', [
      z.strictObject({
        ...providerBase,
        type: z.literal('github'),
        scopes: scopes.default([]),
      }),
      z.strictObject({
        ...providerBase,
        type: z.literal('oidc'),
        issuer,
        scopes: scopes.default(['email', 'profile']),
        requireClaims: z.record(z.string(), z.json()).optional(),
        hostedDomains: z.array(z.string().min(1)).min(1).optional(),
        autoJoinRole: z.enum(['viewer', 'publisher']).optional(),
        revalidateAfterMinutes: z.union([z.literal(0), z.number().min(1)]).default(15),
        backchannelLogout: z.boolean().default(true),
        tokenAuthMethod: z.enum(['client_secret_basic', 'client_secret_post']).default('client_secret_basic'),
      }),
    ]),
  )
  .min(1)

const positiveInt = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^[0-9]+$/)
      .transform(Number),
  ])
  .pipe(z.int().positive())

export const MAX_ARTEFACT_FILES = 10_000

const booleanVar = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

const timeZone = z.string().refine((value) => {
  // Intl also accepts numeric offsets in some runtimes; require a named zone.
  if (!/^[A-Za-z]/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}, 'Expected an IANA time zone name')

const vars = z
  .object({
    FORGE_NAME: z.string().trim().min(1),
    LOCALE: z.enum(['en', 'fr']).default('en'),
    TIMEZONE: timeZone.default('UTC'),
    BRAND: parseJson.pipe(brand).default({ accent }),
    READ_ORIGIN: origin,
    MANAGE_ORIGIN: origin,
    SHORT_ORIGIN: z.preprocess((value) => (value === '' ? undefined : value), origin.optional()),
    ADMIN_EMAILS: csv
      .pipe(z.array(z.email()))
      .transform((emails) => emails.map((email) => email.toLowerCase())),
    AUTH_PROVIDERS: parseJson.pipe(providersSchema),
    MCP_ALLOWED_ORIGINS: csv.pipe(z.array(origin)).optional().default([]),
    ALLOW_DCR: booleanVar,
    PUBLIC_INDEX: booleanVar,
    ALLOW_INDEXING: booleanVar,
    FORGE_COOKIE_KEY: z.string().min(32),
    FORGE_SEAL_KEY: z.string().min(32),
    MAX_FILES_PER_ARTEFACT: positiveInt.pipe(z.int().max(MAX_ARTEFACT_FILES)).default(1_000),
    MAX_BLOB_WRITES_PER_CALL: positiveInt.pipe(z.int().max(900)).default(500),
    MAX_INLINE_BYTES: positiveInt.pipe(z.int().max(8 * 1024 * 1024)).default(2_097_152),
    MAX_UPLOAD_BYTES: positiveInt.pipe(z.int().max(100_000_000)).default(100_000_000),
    REVISION_RETENTION: positiveInt.pipe(z.int().max(100)).default(20),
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
  .refine((value) => value.READ_ORIGIN !== value.MANAGE_ORIGIN, {
    path: ['MANAGE_ORIGIN'],
    message: 'Read and manage origins must differ',
  })
  .refine((value) => value.SHORT_ORIGIN !== value.READ_ORIGIN && value.SHORT_ORIGIN !== value.MANAGE_ORIGIN, {
    path: ['SHORT_ORIGIN'],
    message: 'The short origin must differ from the read and manage origins',
  })
  .refine(({ BRAND, THEME }) => THEME !== undefined || (!BRAND.logo && !BRAND.favicon), {
    path: ['BRAND'],
    message: 'Custom logo and favicon require the THEME binding',
  })

type ProviderVars = z.output<typeof providersSchema>[number]
export type Provider = ProviderVars & { clientSecret: string }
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
  brand: z.output<typeof brand>
  theme?: Fetcher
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
  maxFilesPerArtefact: number
  maxBlobWritesPerCall: number
  maxInlineBytes: number
  maxUploadBytes: number
  revisionRetention: number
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
    console.error(
      'Invalid Forge configuration',
      parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`),
    )
  } else {
    const value = parsed.data
    const errors: string[] = []
    const keys = new Set<string>()
    const providers: Provider[] = []
    for (const provider of value.AUTH_PROVIDERS) {
      const key = `AUTH_${provider.id.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}_CLIENT_SECRET`
      if (keys.has(key)) errors.push(`${key}: duplicate provider id or secret name`)
      keys.add(key)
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
        maxFilesPerArtefact: value.MAX_FILES_PER_ARTEFACT,
        maxBlobWritesPerCall: value.MAX_BLOB_WRITES_PER_CALL,
        maxInlineBytes: value.MAX_INLINE_BYTES,
        maxUploadBytes: value.MAX_UPLOAD_BYTES,
        revisionRetention: value.REVISION_RETENTION,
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
