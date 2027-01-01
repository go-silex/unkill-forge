import { base64url } from 'jose'
import type { Config } from '../config'

// Every value signed for the read origin. The purpose keeps one from answering for another.
// `session-hint` names Manage's current session to the read origin without revealing it. It allows
// nothing: it only spares a handoff to a browser whose read cookie already holds that session.
type Purpose = 'read-session' | 'read-opening' | 'session-hint'

const encoder = new TextEncoder()
const keys = new WeakMap<Config, Promise<CryptoKey>>()

function signingKey(config: Config): Promise<CryptoKey> {
  let key = keys.get(config)
  if (!key) {
    key = crypto.subtle.importKey(
      'raw',
      encoder.encode(config.cookieKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    )
    keys.set(config, key)
  }
  return key
}

function signedMessage(config: Config, purpose: Purpose, payload: string) {
  return encoder.encode(`forge:${purpose}:${config.readOrigin}:${payload}`)
}

export async function signRead(config: Config, purpose: Purpose, payload: string) {
  const mac = await crypto.subtle.sign(
    'HMAC',
    await signingKey(config),
    signedMessage(config, purpose, payload),
  )
  return base64url.encode(new Uint8Array(mac))
}

export async function verifyRead(config: Config, purpose: Purpose, payload: string, mac: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(mac)) return false
  const signature = base64url.decode(mac)
  if (base64url.encode(signature) !== mac) return false
  return crypto.subtle.verify(
    'HMAC',
    await signingKey(config),
    signature,
    signedMessage(config, purpose, payload),
  )
}
