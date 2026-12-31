import { z } from 'zod'
import { accent } from '../brand/defaults'
import { providersSchema } from './provider-settings'
import { distinctDnsHosts, sameSiteOrigins } from './same-site'

export type { ProviderSettings } from './provider-settings'
export { providerSecretName } from './provider-settings'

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

const groupKinds = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$(?![\s\S])/),
      label: z.strictObject({
        en: z.string().trim().min(1).max(40),
        fr: z.string().trim().min(1).max(40),
      }),
    }),
  )
  .max(20)
  .superRefine((kinds, ctx) => {
    const ids = new Set<string>()
    for (const [index, kind] of kinds.entries()) {
      if (ids.has(kind.id))
        ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate group kind' })
      ids.add(kind.id)
    }
  })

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

const authorityLabel = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$(?![\s\S])/)
const delegatedInputs = {
  instance: authorityLabel,
  application: origin,
  identitySource: z.string().min(1),
}
// A mode that Forge no longer starts. It never falls back to another one: the operator chooses again.
const removedModes = new Set<unknown>(['delegated'])
const authorityJson = parseJson.transform((value, ctx) => {
  if (value && typeof value === 'object' && 'mode' in value && removedModes.has(value.mode))
    ctx.addIssue({
      code: 'custom',
      path: ['mode'],
      message: `"${value.mode}" is no longer supported; use "contextual-inherited" with contractVersion "3"`,
    })
  return value
})
// One authority mode per installation. Omitted means standalone. Contextual delegates under contract version
// 2 and contextual-inherited under version 3. Each has a name of its own, and still requires the version:
// losing either one starts nothing.
const authority = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('standalone') }),
  z
    .strictObject({ mode: z.literal('contextual'), contractVersion: z.literal('2'), ...delegatedInputs })
    .transform((contextual) => ({ ...contextual, mode: 'delegated' as const })),
  // Contract version 3: contextual, with the current internal rank of each person instead of a stored level.
  // `service` alone selects the private channel to a Worker of the same account; omitted means mutual TLS.
  z
    .strictObject({
      mode: z.literal('contextual-inherited'),
      contractVersion: z.literal('3'),
      ...delegatedInputs,
      service: authorityLabel.optional(),
    })
    .refine(
      ({ service, application }) => service === undefined || application === `https://${service}.invalid`,
      { path: ['application'], message: 'Must be https://<service>.invalid when service is set' },
    )
    .transform((inherited) => ({ ...inherited, mode: 'delegated' as const })),
])
export type Authority = z.output<typeof authority>

// The restriction of ADR-0003, off when omitted. Standalone, `group` designates the one internal group
// whose active internal members hold the capability; without it, or if it is missing or archived,
// nobody does. Delegated mode refuses the setting: the application gives the opening powers by context.
const externalSharing = z.discriminatedUnion('restricted', [
  z.strictObject({ restricted: z.literal(false) }),
  z.strictObject({ restricted: z.literal(true), group: z.string().trim().min(1).max(64).optional() }),
])
export type ExternalSharing = z.output<typeof externalSharing>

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
  AUTHORITY: authorityJson.pipe(authority).default({ mode: 'standalone' }),
  EXTERNAL_SHARING: parseJson.pipe(externalSharing).default({ restricted: false }),
  MCP_ALLOWED_ORIGINS: csv.pipe(z.array(origin)).optional().default([]),
  ALLOW_DCR: booleanVar,
  ALLOW_MANUAL_GROUPS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  GROUP_KINDS: parseJson.pipe(groupKinds).default([]),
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
  if (value.ADMIN_EMAILS.length && value.AUTH_PROVIDERS.some((p) => p.type === 'oidc' && p.workspaceAdmins))
    ctx.addIssue({
      code: 'custom',
      path: ['ADMIN_EMAILS'],
      message: 'ADMIN_EMAILS must be empty when an OIDC provider sets workspaceAdmins',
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
