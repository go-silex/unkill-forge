import type { Runtime } from '../config'
import { artefactSlug } from './artefact-head'
import { revisionCover } from './gallery-previews'
import { hashSecret } from './index'

export const socialPrefix = '/_forge/social/'

const encoder = new TextEncoder()
type Head = { artefactId: string; revision: number; keyHash: string | null }

// A social image is neither a gallery listing nor a read-session resource. An active share
// must still be active at image fetch time, even if the document has since become public.
function liveHead(db: D1Database, slug: string, shareId: string | null) {
  return db
    .prepare(`SELECT a.id AS artefactId, a.current_revision AS revision, s.key_hash AS keyHash
      FROM artefacts a LEFT JOIN share_links s
        ON s.id = ?2 AND s.artefact_id = a.id AND s.revoked_at IS NULL
      WHERE a.slug = ?1 AND a.deleted_at IS NULL AND a.current_revision > 0
        AND ((?2 IS NULL AND a.visibility = 'public') OR s.id IS NOT NULL)`)
    .bind(slug, shareId)
    .first<Head>()
}

// Image-only capability. Neither the bearer key nor its lookup hash travels in the URL.
function proof(head: Head, slug: string, shareId: string | null) {
  return hashSecret(
    JSON.stringify(['forge:cover:v1', head.artefactId, head.revision, slug, shareId, head.keyHash]),
  )
}

export async function socialImage(
  runtime: Runtime,
  slug: string,
  entry: { artefactId: string; revision: number; shareId?: string },
) {
  const shareId = entry.shareId ?? null
  const head = await liveHead(runtime.env.DB, slug, shareId)
  if (!head || head.artefactId !== entry.artefactId || head.revision !== entry.revision) return null
  const cover = await revisionCover(runtime, head.artefactId, head.revision, true)
  if (!cover) return null
  const token = await proof(head, slug, shareId)
  const url = `${runtime.config.readOrigin}${socialPrefix}${slug}/${shareId ?? 'public'}/${token}`
  return { url, type: cover.type }
}

export async function socialCover(runtime: Runtime, pathname: string, headOnly: boolean) {
  const parts = pathname.slice(socialPrefix.length).split('/')
  const [slug, scope, token] = parts
  if (
    parts.length !== 3 ||
    !artefactSlug.test(slug) ||
    !/^[\w-]{1,128}$/.test(scope) ||
    !/^[\w-]{43}$/.test(token)
  )
    return null
  const shareId = scope === 'public' ? null : scope
  const head = await liveHead(runtime.env.DB, slug, shareId)
  if (!head) return null
  const expected = await proof(head, slug, shareId)
  if (!crypto.subtle.timingSafeEqual(encoder.encode(token), encoder.encode(expected))) return null
  return revisionCover(runtime, head.artefactId, head.revision, headOnly)
}
