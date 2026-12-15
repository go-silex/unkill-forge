import { z } from 'zod'
import { accent } from '../brand/defaults'
import { distinctDnsHosts, sameSiteOrigins } from './same-site'

// Non-secret settings from Wrangler `vars`. The Worker checks them with its secrets and bindings;
// `scripts/deploy.ts` checks them with the same rules before any remote change.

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
export type Brand = z.output<typeof brand>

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
const catalogueFacets = z
  .array(
    z.strictObject({
      prefix: z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$(?![\s\S])/),
      label: z.strictObject({
        en: z.string().trim().min(1).max(40),
        fr: z.string().trim().min(1).max(40),
      }),
    }),
  )
  .max(10)
  .superRefine((facets, ctx) => {
    for (const [index, facet] of facets.entries()) {
      for (let previous = 0; previous < index; previous++) {
        const prefix = facets[previous].prefix
        if (prefix.startsWith(facet.prefix) || facet.prefix.startsWith(prefix)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'prefix'],
            message: 'Facet prefixes must not overlap',
          })
          break
        }
      }
    }
  })

const providerBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  label: z.string().trim().min(1),
  clientId: z.string().min(1),
  sessionMaxHours: z.number().positive().max(8_760).default(8),
}
const scopes = z.array(z.string().regex(/^[^\s]+$/))
const claimName = z.string().min(1)
const nominatedClaims = z.object({
  sub: z.string().regex(/\S/),
  email: z.email(),
  email_verified: z.literal(true),
})
const domain = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i)
  .transform((value) => value.toLowerCase())
const internalRule = z.union([
  z.strictObject({ domains: z.array(domain).min(1) }),
  z.strictObject({ claim: claimName }),
])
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
        bootstrapAdmin: z.boolean().default(false),
        hostedDomains: z.array(z.string().min(1)).min(1).optional(),
        autoJoin: z.boolean().default(false),
        internal: internalRule.optional(),
        groupsClaim: claimName.optional(),
        accessRequests: z.boolean().default(true),
        revalidateAfterMinutes: z.union([z.literal(0), z.number().min(1)]).default(15),
        backchannelLogout: z.boolean().default(true),
        tokenAuthMethod: z.enum(['client_secret_basic', 'client_secret_post']).default('client_secret_basic'),
      }),
    ]),
  )
  .min(1)
  .superRefine((providers, ctx) => {
    const names = new Set<string>()
    const nominees = new Set<string>()
    for (const [index, provider] of providers.entries()) {
      const name = providerSecretName(provider.id)
      if (names.has(name))
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `Duplicate provider ID or secret name ${name}`,
        })
      names.add(name)
      if (provider.type !== 'oidc' || !provider.bootstrapAdmin) continue

      const claims = nominatedClaims.safeParse(provider.requireClaims)
      if (!claims.success) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'requireClaims'],
          message: 'bootstrapAdmin requires an exact sub, email, and email_verified: true',
        })
      } else {
        const nominee = JSON.stringify([URL.parse(provider.issuer)?.href, provider.clientId, claims.data.sub])
        if (nominees.has(nominee))
          ctx.addIssue({
            code: 'custom',
            path: [index, 'bootstrapAdmin'],
            message: 'Duplicate OIDC administrator nomination',
          })
        nominees.add(nominee)
      }
      if (provider.autoJoin || provider.accessRequests)
        ctx.addIssue({
          code: 'custom',
          path: [index, 'bootstrapAdmin'],
          message: 'bootstrapAdmin requires autoJoin: false and accessRequests: false',
        })
    }
  })
export type ProviderSettings = z.output<typeof providersSchema>[number]

const providerJson = parseJson.transform((value, ctx) => {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      if (entry && typeof entry === 'object' && Object.hasOwn(entry, 'autoJoinRole')) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'autoJoinRole'],
          message: 'autoJoinRole has been replaced by autoJoin (a boolean)',
        })
      }
    }
  }
  return value
})

// The Worker secret that holds a provider's client secret.
export function providerSecretName(id: string) {
  return `AUTH_${id.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}_CLIENT_SECRET`
}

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

export const settings = z.object({
  FORGE_NAME: z.string().trim().min(1),
  LOCALE: z.enum(['en', 'fr']).default('en'),
  TIMEZONE: timeZone.default('UTC'),
  BRAND: parseJson.pipe(brand).default({ accent }),
  MANAGE_NAVIGATION: z.enum(['sidebar', 'topbar']).default('sidebar'),
  PUBLIC_GALLERY_LAYOUT: z.enum(['featured', 'uniform']).default('featured'),
  READ_ORIGIN: origin,
  MANAGE_ORIGIN: origin,
  SHORT_ORIGIN: z.preprocess((value) => (value === '' ? undefined : value), origin.optional()),
  ADMIN_EMAILS: csv
    .pipe(z.array(z.email()))
    .transform((emails) => emails.map((email) => email.toLowerCase())),
  AUTH_PROVIDERS: providerJson.pipe(providersSchema),
  MCP_ALLOWED_ORIGINS: csv.pipe(z.array(origin)).optional().default([]),
  ALLOW_DCR: booleanVar,
  PUBLIC_INDEX: booleanVar,
  ALLOW_INDEXING: booleanVar,
  CATALOGUE_FACETS: parseJson.pipe(catalogueFacets).default([]),
  MAX_FILES_PER_ARTEFACT: positiveInt.pipe(z.int().max(MAX_ARTEFACT_FILES)).default(1_000),
  MAX_BLOB_WRITES_PER_CALL: positiveInt.pipe(z.int().max(900)).default(500),
  MAX_INLINE_BYTES: positiveInt.pipe(z.int().max(8 * 1024 * 1024)).default(2_097_152),
  MAX_UPLOAD_BYTES: positiveInt.pipe(z.int().max(100_000_000)).default(100_000_000),
  REVISION_RETENTION: positiveInt.pipe(z.int().max(100)).default(20),
  SLIDE_CURRENT_CLASSES: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    )
    .pipe(z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/)).max(10)),
})

type Related = Pick<
  z.output<typeof settings>,
  'READ_ORIGIN' | 'MANAGE_ORIGIN' | 'SHORT_ORIGIN' | 'BRAND' | 'ADMIN_EMAILS' | 'AUTH_PROVIDERS'
> & {
  THEME?: unknown
}

// Rules across settings; THEME is the operator's theme binding, present or not.
export function checkSettings<T extends Related>(
  value: T,
  ctx: z.RefinementCtx<T>,
  pendingSiteCheck = false,
) {
  if (value.READ_ORIGIN === value.MANAGE_ORIGIN)
    ctx.addIssue({ code: 'custom', path: ['MANAGE_ORIGIN'], message: 'Read and manage origins must differ' })
  if (
    value.READ_ORIGIN !== value.MANAGE_ORIGIN &&
    !(pendingSiteCheck
      ? distinctDnsHosts(value.READ_ORIGIN, value.MANAGE_ORIGIN)
      : sameSiteOrigins(value.READ_ORIGIN, value.MANAGE_ORIGIN))
  )
    ctx.addIssue({
      code: 'custom',
      path: ['MANAGE_ORIGIN'],
      message:
        'Read and manage origins must use distinct DNS hosts on the same site; deploy with bun run deploy',
    })
  if (value.SHORT_ORIGIN === value.READ_ORIGIN || value.SHORT_ORIGIN === value.MANAGE_ORIGIN)
    ctx.addIssue({
      code: 'custom',
      path: ['SHORT_ORIGIN'],
      message: 'The short origin must differ from the read and manage origins',
    })
  if (value.ADMIN_EMAILS.length && value.AUTH_PROVIDERS.some((p) => p.type === 'oidc' && p.bootstrapAdmin))
    ctx.addIssue({
      code: 'custom',
      path: ['ADMIN_EMAILS'],
      message: 'ADMIN_EMAILS must be empty when an OIDC provider sets bootstrapAdmin',
    })
  if (value.THEME === undefined && (value.BRAND.logo || value.BRAND.favicon))
    ctx.addIssue({
      code: 'custom',
      path: ['BRAND'],
      message: 'Custom logo and favicon require the THEME binding',
    })
}

// Each issue as `path: rule`. Zod's messages state the rule; they do not quote the configured value.
export function settingsIssues(error: z.ZodError): string[] {
  return error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`)
}
