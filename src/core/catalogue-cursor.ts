import { base64url, CompactEncrypt, compactDecrypt } from 'jose'
import { z } from 'zod'
import type { Config } from '../config'

const access = z.enum(['private', 'internal', 'groups', 'shared', 'public']).nullable()
const tag = z.string().optional()
const legacy = z.union([
  z.tuple([z.string(), access, z.literal('recent'), z.int(), z.string(), tag]),
  z.tuple([z.string(), access, z.literal('slug-scan'), z.string(), tag]),
  z.tuple([z.string(), access, z.enum(['slug', 'title']), z.string(), z.string()]),
])
const current = z.object({
  member: z.string(),
  query: z.string(),
  access,
  sort: z.enum(['recent', 'title']),
  tag,
  marker: z.int().nonnegative(),
  term: z.string(),
  updatedAt: z.int(),
  id: z.string(),
})
export type CatalogueCursor = z.infer<typeof current>
const encoder = new TextEncoder()
const keys = new WeakMap<Config, Promise<Uint8Array<ArrayBuffer>>>()
function key(config: Config) {
  let value = keys.get(config)
  if (!value) {
    value = crypto.subtle
      .digest('SHA-256', encoder.encode(`forge:catalogue-cursor:v1:${config.cookieKey}`))
      .then((bits) => new Uint8Array(bits))
    keys.set(config, value)
  }
  return value
}

export async function encodeCatalogueCursor(config: Config, cursor: CatalogueCursor) {
  const sealed = await new CompactEncrypt(encoder.encode(JSON.stringify(cursor)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'forge-catalogue-cursor' })
    .encrypt(await key(config))
  return `v1.${sealed}`
}

export async function decodeCatalogueCursor(config: Config, token: string) {
  if (token.length > 4096) throw new Error('Invalid cursor')
  if (!token.startsWith('v1.')) {
    return {
      kind: 'legacy',
      value: legacy.parse(JSON.parse(new TextDecoder().decode(base64url.decode(token)))),
    } as const
  }
  const { plaintext, protectedHeader } = await compactDecrypt(token.slice(3), await key(config))
  if (
    protectedHeader.alg !== 'dir' ||
    protectedHeader.enc !== 'A256GCM' ||
    protectedHeader.typ !== 'forge-catalogue-cursor'
  )
    throw new Error('Invalid cursor')
  return { kind: 'current', value: current.parse(JSON.parse(new TextDecoder().decode(plaintext))) } as const
}
