import type { Provider } from '../config'
import { artefactSlug } from './artefact-head'
import { auditChange } from './audit'
import { type DirectoryGroupKey, validDirectoryPathKey } from './directory-groups'
import { groupAdminSql } from './group-access'
import { type LocalRuntime, localAdministration } from './local-authority'

type GroupKey = { id: string; slug: string }
export type BindingSnapshot = { provider: string | null; binding: DirectoryGroupKey | null; version: string }
const snapshotSql = `(?12 = 0 OR (
  g.provider IS ?13
  AND COALESCE((SELECT id FROM audit_log WHERE action IN ('group.link', 'group.unlink', 'group.rekey')
    AND json_extract(detail_json, '$.id') = g.id ORDER BY rowid DESC LIMIT 1), '') = ?14
  AND ((?15 = 0 AND NOT EXISTS (SELECT 1 FROM group_bindings WHERE group_id = g.id))
    OR (?15 = 1 AND EXISTS (SELECT 1 FROM group_bindings WHERE group_id = g.id
      AND source_id = ?13 AND external_type = ?16 AND external_id = ?17)))))`
const markSql = `INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT ?4, ?5, ?1, ?6, ?7 FROM groups g WHERE g.id = ?2 AND g.slug = ?3
    AND ${groupAdminSql('?1')}
    AND ${snapshotSql}
    AND ((?8 = 'unlink' AND g.provider IS NOT NULL) OR
      (?8 = 'link' AND g.provider IS NULL AND NOT EXISTS (SELECT 1 FROM group_bindings WHERE group_id = g.id)
        AND NOT EXISTS (SELECT 1 FROM group_bindings WHERE source_id = ?9 AND external_type = ?10 AND external_id = ?11)))`

function marker(
  db: D1Database,
  actor: string,
  group: GroupKey,
  now: number,
  action: 'link' | 'unlink',
  binding?: DirectoryGroupKey,
  snapshot?: BindingSnapshot,
) {
  const id = crypto.randomUUID()
  return {
    id,
    statement: db
      .prepare(markSql)
      .bind(
        actor,
        group.id,
        group.slug,
        id,
        now,
        `group.${action}`,
        JSON.stringify({ id: group.id, slug: group.slug, ...binding }),
        action,
        binding?.source ?? '',
        binding?.externalType ?? '',
        binding?.externalId ?? '',
        ...snapshotArgs(snapshot),
      ),
  }
}

function snapshotArgs(snapshot?: BindingSnapshot) {
  return [
    snapshot ? 1 : 0,
    snapshot?.provider ?? null,
    snapshot?.version ?? '',
    snapshot?.binding ? 1 : 0,
    snapshot?.binding?.externalType ?? '',
    snapshot?.binding?.externalId ?? '',
  ] as const
}

export async function linkGroup(
  runtime: LocalRuntime,
  actor: string,
  group: GroupKey,
  binding: DirectoryGroupKey,
  providers: readonly Provider[],
  now: number,
  snapshot?: BindingSnapshot,
): Promise<boolean> {
  const db = localAdministration(runtime)
  if (
    !validDirectoryPathKey(binding) ||
    !providers.some((p) => p.id === binding.source && p.type === 'oidc' && p.directorySync)
  )
    return false
  const event = marker(db, actor, group, now, 'link', binding, snapshot)
  const [result] = await db.batch([
    event.statement,
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT lower(hex(randomblob(16))), ?3, ?4, 'invite.revoke', json_object('id', token_hash)
      FROM invites WHERE used_at IS NULL AND token_hash IN (SELECT invite_hash FROM invite_groups WHERE group_id = ?2)
      AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)`)
      .bind(event.id, group.id, now, actor),
    db
      .prepare(`DELETE FROM invites WHERE used_at IS NULL AND token_hash IN
      (SELECT invite_hash FROM invite_groups WHERE group_id = ?2) AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)`)
      .bind(event.id, group.id),
    db
      .prepare(
        'DELETE FROM group_members WHERE group_id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id),
    db
      .prepare(
        'DELETE FROM group_managers WHERE group_id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id),
    db
      .prepare(
        'UPDATE groups SET provider = ?3 WHERE id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id, binding.source),
    db
      .prepare(`INSERT INTO group_bindings (group_id, source_id, external_type, external_id, last_synced_at)
      SELECT ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)`)
      .bind(event.id, group.id, binding.source, binding.externalType, binding.externalId, now),
  ])
  return result.meta.changes === 1
}

export async function unlinkGroup(
  runtime: LocalRuntime,
  actor: string,
  group: GroupKey,
  now: number,
  snapshot?: BindingSnapshot,
): Promise<boolean> {
  const db = localAdministration(runtime)
  const event = marker(db, actor, group, now, 'unlink', undefined, snapshot)
  const [result] = await db.batch([
    event.statement,
    db
      .prepare(
        'DELETE FROM group_bindings WHERE group_id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id),
    db
      .prepare(
        'UPDATE groups SET provider = NULL WHERE id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id),
    db
      .prepare(
        'DELETE FROM group_members WHERE group_id = ?2 AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?1)',
      )
      .bind(event.id, group.id),
  ])
  return result.meta.changes === 1
}

export async function rekeyGroup(
  runtime: LocalRuntime,
  actor: string,
  group: GroupKey,
  slug: string,
  now: number,
  snapshot?: BindingSnapshot,
): Promise<boolean> {
  const db = localAdministration(runtime)
  if (!artefactSlug.test(slug)) return false
  const [result] = await db.batch([
    db
      .prepare(`UPDATE groups AS g SET slug = ?4 WHERE g.id = ?2 AND g.slug = ?3 AND g.provider IS NOT NULL
      AND ${groupAdminSql('?1')}
      AND ${snapshotSql}
      AND g.slug <> ?4 AND NOT EXISTS (SELECT 1 FROM groups WHERE slug = ?4) RETURNING id`)
      .bind(
        actor,
        group.id,
        group.slug,
        slug,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        ...snapshotArgs(snapshot),
      ),
    auditChange(db, now, actor, 'group.rekey', { id: group.id, slug: group.slug, newSlug: slug }),
  ])
  return result.results.length === 1
}
