import { artefactSlug } from './artefact-head'
import { isDirectoryDotSegment, validDirectoryString } from './directory-keys'
import type { Affiliation } from './index'
import { type LocalRuntime, localAdministration } from './local-authority'

export type DirectoryGroupKey = { source: string; externalType: string; externalId: string }
export type DirectoryGroupInput = {
  name: string
  kind?: string | null
  affiliation: Affiliation
  slugHint?: string
  status?: 'active' | 'archived'
}
type DirectoryGroup = {
  groupId: string
  slug: string
  name: string
  kind: string | null
  affiliation: Affiliation
  status: 'active' | 'archived'
  binding: { source: string; externalType: string; externalId: string; lastSyncedAt: number }
  created: boolean
}
export type DirectoryGroupResult =
  | { ok: true; group: DirectoryGroup }
  | { ok: true; archived: true; created: false }
  | { ok: false; error: 'invalid_input' | 'affiliation_immutable' }

const kindPattern = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
export function validDirectoryKey(key: DirectoryGroupKey): boolean {
  return (
    key.source.length > 0 &&
    key.source.length <= 64 &&
    /^[a-z0-9][a-z0-9_-]{0,31}$/.test(key.externalType) &&
    validDirectoryString(key.externalId, 256)
  )
}

// Legacy keys remain usable as stored references even when they cannot appear in a URL.
export function validDirectoryPathKey(key: DirectoryGroupKey): boolean {
  return !isDirectoryDotSegment(key.externalId) && validDirectoryKey(key)
}

function slugBase(name: string, kind: string | null, hint?: string): string {
  if (hint && artefactSlug.test(hint)) return hint
  return (
    `${kind ? `${kind}-` : ''}${name}`
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
      .replace(/-+$/g, '') || 'group'
  )
}

type GroupRow = {
  groupId: string
  slug: string
  name: string
  kind: string | null
  affiliation: Affiliation
  status: 'active' | 'archived'
  lastSyncedAt: number
}

export async function upsertDirectoryGroup(
  runtime: LocalRuntime,
  key: DirectoryGroupKey,
  input: DirectoryGroupInput,
  now: number,
): Promise<DirectoryGroupResult> {
  const db = localAdministration(runtime)
  const name = input.name.trim()
  const kind = input.kind ?? null
  const status = input.status ?? 'active'
  if (
    !validDirectoryPathKey(key) ||
    !validDirectoryString(name, 100) ||
    (kind !== null && !kindPattern.test(kind)) ||
    !['internal', 'external'].includes(input.affiliation) ||
    !['active', 'archived'].includes(status)
  )
    return { ok: false, error: 'invalid_input' }
  const id = crypto.randomUUID()
  const base = slugBase(name, kind, input.slugHint)
  const randomSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6)
  const args = [key.source, key.externalType, key.externalId] as const
  const results = await db.batch([
    db
      .prepare(`SELECT g.affiliation FROM group_bindings b JOIN groups g ON g.id = b.group_id
      WHERE b.source_id = ? AND b.external_type = ? AND b.external_id = ?`)
      .bind(...args),
    db
      .prepare(`WITH RECURSIVE candidates(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM candidates WHERE n < 100),
      slugs(slug, priority) AS (
        SELECT CASE WHEN n = 1 THEN ?2 ELSE rtrim(substr(?2, 1, 64-length('-' || n)), '-') || '-' || n END, n FROM candidates
        UNION ALL SELECT rtrim(substr(?2, 1, 57), '-') || '-' || ?3, 101
      )
      INSERT INTO groups (id, slug, name, kind, affiliation, status, provider, created_by, created_at)
      SELECT ?1, slug, ?4, ?5, ?6, 'active', ?7, NULL, ?8 FROM slugs
      WHERE ?9 = 'active' AND NOT EXISTS (SELECT 1 FROM groups WHERE groups.slug = slugs.slug)
        AND NOT EXISTS (SELECT 1 FROM group_bindings WHERE source_id = ?7 AND external_type = ?10 AND external_id = ?11)
      ORDER BY priority LIMIT 1`)
      .bind(
        id,
        base,
        randomSuffix,
        name,
        kind,
        input.affiliation,
        key.source,
        now,
        status,
        key.externalType,
        key.externalId,
      ),
    db
      .prepare(`INSERT INTO group_bindings (group_id, source_id, external_type, external_id, last_synced_at)
      SELECT id, ?, ?, ?, ? FROM groups WHERE id = ?`)
      .bind(...args, now, id),
    db
      .prepare(`UPDATE groups SET name = ?1, kind = ?2, status = ?3 WHERE affiliation = ?4
      AND id IN (SELECT group_id FROM group_bindings WHERE source_id = ?5 AND external_type = ?6 AND external_id = ?7)`)
      .bind(name, kind, status, input.affiliation, ...args),
    db
      .prepare(`UPDATE group_bindings SET last_synced_at = ?1 WHERE source_id = ?2 AND external_type = ?3 AND external_id = ?4
      AND EXISTS (SELECT 1 FROM groups WHERE id = group_id AND affiliation = ?5)`)
      .bind(now, ...args, input.affiliation),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?1, ?2, NULL, 'group.directory', json_object('source', source_id, 'id', group_id,
        'externalType', external_type, 'externalId', external_id, 'status', ?3)
      FROM group_bindings WHERE source_id = ?4 AND external_type = ?5 AND external_id = ?6 AND changes() = 1`)
      .bind(crypto.randomUUID(), now, status, ...args),
    db
      .prepare(`SELECT g.id AS groupId, g.slug, g.name, g.kind, g.affiliation, g.status, b.last_synced_at AS lastSyncedAt
      FROM group_bindings b JOIN groups g ON g.id = b.group_id
      WHERE b.source_id = ? AND b.external_type = ? AND b.external_id = ?`)
      .bind(...args),
  ])
  const previous = results[0].results[0] as { affiliation: Affiliation } | undefined
  if (previous && previous.affiliation !== input.affiliation)
    return { ok: false, error: 'affiliation_immutable' }
  const row = results[results.length - 1].results[0] as GroupRow | undefined
  if (!row) {
    if (status === 'archived') return { ok: true, archived: true, created: false }
    throw new Error('Unable to allocate a unique group slug')
  }
  const { lastSyncedAt, ...group } = row
  return { ok: true, group: { ...group, binding: { ...key, lastSyncedAt }, created: row.groupId === id } }
}
