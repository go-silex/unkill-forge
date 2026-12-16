import { z } from 'zod'

const issuer = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password && !url.search && !url.hash
}, 'Expected an HTTPS issuer URL without credentials, query or fragment')
const providerBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$(?![\s\S])/),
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
const domainName = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i)
const domain = domainName.transform((value) => value.toLowerCase())
const internalRule = z.union([
  z.strictObject({ domains: z.array(domain).min(1) }),
  z.strictObject({ claim: claimName }),
])
export const providersSchema = z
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
        workspaceAdmins: z
          .array(z.strictObject({ email: z.email(), hd: domainName }))
          .min(1)
          .optional(),
        hostedDomains: z.array(z.string().min(1)).min(1).optional(),
        autoJoin: z.boolean().default(false),
        internal: internalRule.optional(),
        directorySync: z.boolean().default(false),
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
      if (provider.type !== 'oidc') continue
      if (provider.directorySync && provider.id.length > 64)
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: 'Directory source ID must be at most 64 characters',
        })
      if (provider.directorySync && (provider.bootstrapAdmin || provider.workspaceAdmins))
        ctx.addIssue({
          code: 'custom',
          path: [index, 'directorySync'],
          message: 'directorySync is not allowed on administrator bootstrap providers',
        })
      if (provider.workspaceAdmins) {
        const emails = new Set<string>()
        for (const [adminIndex, admin] of provider.workspaceAdmins.entries()) {
          const email = admin.email.toLowerCase()
          if (emails.has(email))
            ctx.addIssue({
              code: 'custom',
              path: [index, 'workspaceAdmins', adminIndex, 'email'],
              message: 'Duplicate workspace administrator email',
            })
          emails.add(email)
        }
        if (
          providers.length !== 1 ||
          provider.issuer !== 'https://accounts.google.com' ||
          provider.autoJoin ||
          provider.accessRequests ||
          provider.bootstrapAdmin ||
          provider.internal !== undefined ||
          provider.directorySync
        )
          ctx.addIssue({
            code: 'custom',
            path: [index, 'workspaceAdmins'],
            message:
              'workspaceAdmins requires a sole Google provider with closed admission and no other admin or membership rules',
          })
      }
      if (!provider.bootstrapAdmin) continue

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
function normalizedProviderId(id: string) {
  return id.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')
}

// The Worker secret that holds a provider's client secret.
export function providerSecretName(id: string) {
  return `AUTH_${normalizedProviderId(id)}_CLIENT_SECRET`
}

export function directoryTokenSecretName(id: string) {
  return `DIRECTORY_${normalizedProviderId(id)}_TOKEN`
}
