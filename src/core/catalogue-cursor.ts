import { base64url } from 'jose'
import { z } from 'zod'
import type { Config } from '../config'
import { ArtefactError } from './artefact-error'

type Settings = {
  member: string
  query: string
  access: string | null
  sort: 'recent' | 'title'
  filter?: string
  favourites?: boolean
  mine?: boolean
  archived?: boolean
}

const payload = z.object({
  reader: z.string(),
  order: z.union([z.int(), z.string()]),
  id: z.string(),
})
type CatalogueCursor = z.infer<typeof payload>
const prefix = 'v4.'
const ivLength = 12
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const keys = new WeakMap<Config, Promise<CryptoKey>>()
function key(config: Config) {
  let value = keys.get(config)
  if (!value) {
    value = crypto.subtle
      .digest('SHA-256', encoder.encode(`forge:catalogue-cursor:v4:${config.cookieKey}`))
      .then((bits) => crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']))
    keys.set(config, value)
  }
  return value
}

function parameters(
  iv: Uint8Array<ArrayBuffer>,
  { member, query, access, sort, filter, favourites, mine, archived }: Settings,
) {
  const values: unknown[] = [member, query, access, sort, filter]
  if (favourites || mine || archived) values.push(!!favourites)
  if (mine || archived) values.push(!!mine)
  if (archived) values.push(true)
  return {
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(JSON.stringify(values)),
  }
}

// Keep the original seek position confidential even if the row is later edited or access is revoked.
export async function encodeCatalogueCursor(config: Config, settings: Settings, cursor: CatalogueCursor) {
  const iv = crypto.getRandomValues(new Uint8Array(ivLength))
  const ciphertext = await crypto.subtle.encrypt(
    parameters(iv, settings),
    await key(config),
    encoder.encode(JSON.stringify(cursor)),
  )
  const bytes = new Uint8Array(ivLength + ciphertext.byteLength)
  bytes.set(iv)
  bytes.set(new Uint8Array(ciphertext), ivLength)
  return prefix + base64url.encode(bytes)
}

export async function readCatalogueContinuation(
  config: Config,
  token: string | undefined,
  settings: Settings,
) {
  if (token === undefined) return undefined
  try {
    if (!token.startsWith(prefix) || token.length > 4096) throw new Error()
    const encoded = token.slice(prefix.length)
    const bytes = base64url.decode(encoded) as Uint8Array<ArrayBuffer>
    if (base64url.encode(bytes) !== encoded) throw new Error()
    const plaintext = await crypto.subtle.decrypt(
      parameters(bytes.subarray(0, ivLength), settings),
      await key(config),
      bytes.subarray(ivLength),
    )
    return payload.parse(JSON.parse(decoder.decode(plaintext)))
  } catch {
    throw new ArtefactError('invalid_input', 'Invalid catalogue query or cursor')
  }
}
