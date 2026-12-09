import { base64url } from 'jose'
import { framedSlug, roomSessionPrefix } from '../reading-room/paths'
import { validShareKey } from './share-keys'

export const publicHome = '/?public=1'

// The URL path encodes each published POSIX segment independently.
export function artefactPath(pathname: string) {
  const match = /^\/a\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?:\/(.*))?$/.exec(pathname)
  if (!match) return null
  const [, slug, encoded] = match
  const path = decodeArtefactPath(encoded)
  return path === null ? null : { slug, path }
}

export function sharePath(pathname: string) {
  const match = /^\/s\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/([^/]+)(?:\/(.*))?$/.exec(pathname)
  if (!match) return null
  const [, slug, key, encoded] = match
  if (!validShareKey(key)) return null
  const path = decodeArtefactPath(encoded)
  return path === null ? null : { slug, key, path }
}

export const maxRedirectPrefix = 6_212 // 512 four-byte code points, plus the namespace and slug.

export function redirectPrefix(value: string) {
  if (value.length > maxRedirectPrefix || !value.endsWith('/') || /[?#\\\p{Cc}]/u.test(value)) return null
  if (URL.parse(value, 'https://forge.invalid')?.pathname !== value) return null
  for (const [encoded, hex] of value.matchAll(/%([0-9A-Fa-f]{2})/g)) {
    if (encoded !== encoded.toUpperCase() || /[A-Za-z0-9._~-]/.test(String.fromCharCode(parseInt(hex, 16))))
      return null
  }
  const canonical = artefactPath(value)
  if (canonical && canonical.path !== undefined) return { ...canonical, kind: 'a' } as const
  // Share redirects move the slug, never match or replace bearer keys.
  const share = value.startsWith('/s/') ? artefactPath(`/a/${value.slice(3)}`) : null
  return share?.path === '' ? ({ ...share, kind: 's' } as const) : null
}

function decodeArtefactPath(encoded: string | undefined) {
  if (encoded === undefined || encoded === '') return encoded

  const directory = encoded.endsWith('/')
  const parts = (directory ? encoded.slice(0, -1) : encoded).split('/')
  try {
    const decoded = parts.map(decodeURIComponent)
    if (decoded.some((segment) => !segment || segment.startsWith('.') || /[/\\\p{Cc}]/u.test(segment))) {
      return null
    }
    const path = decoded.join('/')
    return /^.{1,512}$/su.test(path) ? (directory ? `${path}/` : path) : null
  } catch {
    return null
  }
}

export const maxReadReturnLength = 8_192
const maxEncodedReturnLength = Math.ceil((maxReadReturnLength * 4) / 3)
const returnDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function decodeReadReturnPath(encoded: string | null, origin: string): string | null {
  if (!encoded || encoded.length > maxEncodedReturnLength || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null
  try {
    return readReturnPath(returnDecoder.decode(base64url.decode(encoded)), origin)
  } catch {
    return null
  }
}

export function readReturnPath(raw: string | null, origin: string): string | null {
  if (!raw || (!raw.startsWith('/a/') && !raw.startsWith(roomSessionPrefix)) || /[\\\p{Cc}]/u.test(raw))
    return null
  const url = URL.parse(raw, origin)
  if (!url || url.origin !== origin || url.hash) return null
  const { pathname, search } = url
  if (pathname.length + search.length > maxReadReturnLength) return null
  if (raw.startsWith(roomSessionPrefix)) {
    return pathname.startsWith(roomSessionPrefix) && framedSlug(pathname, roomSessionPrefix)
      ? pathname + search
      : null
  }
  const target = artefactPath(pathname)
  return target && target.path !== undefined ? pathname + search : null
}
