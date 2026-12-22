import type { Runtime } from '../config'
import { accessRankSql } from './artefact-access'
import type { ArtefactFile, Visibility } from './artefact-head'
import type { ReadSession } from './handoffs'
import { hashSecret } from './index'
import { encodeFilePath, revisionEntry } from './revision-entry'
import { trackShareUse } from './share-usage'

type Target = { id: string; revision: number; visibility: Visibility; deletedAt: number | null; rank: number }

async function findRedirect(
  db: D1Database,
  slug: string,
  pathname: string,
  keyHash?: string,
  memberId?: string,
) {
  const kind = keyHash === undefined ? 'a' : 's'
  const root = `/${kind}/${slug}/`
  const prefixes = [root]
  if (kind === 'a') {
    for (let end = pathname.indexOf('/', root.length); end !== -1; end = pathname.indexOf('/', end + 1))
      prefixes.push(pathname.slice(0, end + 1))
  }
  const target = await db
    .prepare(`SELECT r.from_prefix AS prefix, r.target_path AS path, a.id, a.slug, a.visibility,
      a.deleted_at AS deletedAt, ${accessRankSql('a', '?4')} AS rank
      FROM json_each(?1) p JOIN redirects r ON r.from_prefix = p.value
      JOIN artefacts a ON a.id = r.target_artefact_id
      WHERE NOT EXISTS (SELECT 1 FROM artefacts WHERE slug = ?2)
      AND (?3 IS NULL OR EXISTS (
        SELECT 1 FROM share_links WHERE key_hash = ?3 AND artefact_id = a.id AND revoked_at IS NULL
      ))
      ORDER BY length(r.from_prefix) DESC LIMIT 1`)
    .bind(JSON.stringify(prefixes), slug, keyHash ?? null, memberId ?? null)
    .first<{ prefix: string; path: string; slug: string } & Omit<Target, 'revision'>>()
  if (!target || target.deletedAt !== null) return null
  return {
    id: target.id,
    location: `/${kind}/${target.slug}/${target.path}${pathname.slice(target.prefix.length)}`,
    visibility: target.visibility,
    rank: target.rank,
  }
}

export async function canonicalTarget(db: D1Database, slug: string, pathname: string, memberId?: string) {
  const target = await db
    .prepare(`SELECT a.id, a.current_revision AS revision, a.visibility, a.deleted_at AS deletedAt,
      ${accessRankSql('a', '?2')} AS rank FROM artefacts a WHERE a.slug = ?1`)
    .bind(slug, memberId ?? null)
    .first<Target>()
  if (target) return target.deletedAt === null ? target : null
  return findRedirect(db, slug, pathname, undefined, memberId)
}

export async function canonicalRead(
  { env: { DB: db }, config }: Runtime,
  slug: string,
  path: string,
  pathname: string,
  session: () => Promise<ReadSession | null>,
) {
  let target = await canonicalTarget(db, slug, pathname)
  // Delegated, no local member decides: the caller opens this document as one operation, at the
  // address an alias leads to. A missing one takes the same way, so a refusal looks no different.
  if (config.authority.mode === 'delegated' && target?.visibility !== 'public') {
    const address = target && 'location' in target ? target.location : pathname
    return { kind: 'protected', id: target?.id ?? null, pathname: address } as const
  }
  if (!target) return { kind: 'not-found' } as const
  if (target.visibility !== 'public') {
    const current = await session()
    if (!current) return { kind: 'sign-in' } as const
    const { member } = current.session
    if (member.status === 'active') {
      target = await canonicalTarget(db, slug, pathname, member.id)
      if (!target || (target.visibility !== 'public' && target.rank === 0))
        return { kind: 'not-found' } as const
    }
    if (target.visibility !== 'public') {
      if (!current.fresh) return { kind: 'revalidate' } as const
      if (member.status !== 'active') return { kind: 'pending' } as const
    }
  }
  if ('location' in target) return { kind: 'redirect', location: target.location } as const
  const resolved = await resolveReadFile(db, target.id, target.revision, path)
  return resolved.kind === 'serve' ? { ...resolved, public: target.visibility === 'public' } : resolved
}

export type ResolvedFile =
  | { kind: 'not-found' }
  | { kind: 'slash' }
  | { kind: 'serve'; artefactId: string; revision: number; file: ArtefactFile }

export async function resolveReadFile(
  db: D1Database,
  artefactId: string,
  revision: number,
  path: string,
): Promise<ResolvedFile> {
  const directory = path === '' || path.endsWith('/')
  const index = directory ? `${path}index.html` : `${path}/index.html`
  const file = await db
    .prepare(`SELECT path, size, content_type AS type, sha256 FROM files
      WHERE artefact_id = ?1 AND revision = ?2 AND path IN (?3, ?4, ?5)
      ORDER BY CASE path WHEN ?3 THEN 0 WHEN ?4 THEN 1 ELSE 2 END LIMIT 1`)
    .bind(artefactId, revision, directory ? null : path, index, directory ? null : `${path}.html`)
    .first<ArtefactFile>()
  if (!file) return { kind: 'not-found' }
  if (!directory && file.path === index) return { kind: 'slash' }
  return { kind: 'serve', artefactId, revision, file }
}

export async function shareRead(
  { env: { DB: db } }: Runtime,
  slug: string,
  key: string,
  path: string | undefined,
  pathname: string,
  ctx: ExecutionContext,
) {
  const keyHash = await hashSecret(key)
  const link = await db
    .prepare(`SELECT s.id, a.id AS artefactId, s.last_used_at AS lastUsedAt,
      a.current_revision AS revision FROM artefacts a LEFT JOIN share_links s
      ON s.key_hash = ? AND s.artefact_id = a.id AND s.revoked_at IS NULL AND a.deleted_at IS NULL
      WHERE a.slug = ?`)
    .bind(keyHash, slug)
    .first<{ id: string | null; artefactId: string; lastUsedAt: number | null; revision: number }>()
  if (!link) {
    const target = await findRedirect(db, slug, pathname, keyHash)
    if (target) return { kind: 'redirect', location: target.location } as const
  }
  if (!link?.id) return { kind: 'not-found' } as const
  if (path === undefined) return { kind: 'slash' } as const
  const resolved = await resolveReadFile(db, link.artefactId, link.revision, path)
  if (resolved.kind === 'not-found' && path === '') {
    const entry = await revisionEntry(db, link.artefactId, link.revision, { ctx })
    if (entry !== null) return { kind: 'entry', path: encodeFilePath(entry) } as const
  }
  if (resolved.kind !== 'serve') return resolved
  trackShareUse(db, ctx, { id: link.id, lastUsedAt: link.lastUsedAt })
  // The reader counts a visit only once the bytes are served.
  return { ...resolved, shareId: link.id }
}
