import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, requireArtefactAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, diagnostic, liveHead, normaliseTags } from './artefact-head'
import { replaceArtefactTags } from './artefact-tags'
import { auditGuarded, refusedChange } from './audit'
import { computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

// The guarded write's rank of the actor, the member at parameter `at` and, delegated, its facts at the
// next one; and the actor's statements that must run first in the batch.
function guardedActor(actor: Actor, artefact: string, at: number) {
  const facts = actorFacts(actor)
  return {
    rank: accessRankSql(artefact, `?${at}`, facts === undefined ? undefined : `?${at + 1}`),
    values: facts === undefined ? [actor.id] : [actor.id, facts],
    first: isDelegated(actor) ? [actor.delegated.ensure] : [],
  }
}

// Each settings write below re-checks in its own statement the artefact ID, slug, liveness and the
// rank its decision required, with the same actor facts; a refused write aborts the whole batch
// (`auditGuarded`) and the decision is read again to report it.
export async function setArtefactTags(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  tags: string[],
  expectedId?: string,
) {
  const normalised = normaliseTags(tags)
  const { id } = await liveHead(db, actor, slug, 'editor', expectedId)
  const now = Date.now()
  const guarded = guardedActor(actor, 'artefacts', 4)
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(
          `UPDATE artefacts SET updated_at = MAX(?1, updated_at)
      WHERE id = ?2 AND slug = ?3 AND deleted_at IS NULL AND `.concat(guarded.rank, ' >= 2'),
        )
        .bind(now, id, slug, ...guarded.values),
      auditGuarded(db, now, actor.id, 'artefact.tags', { tags: normalised }, id),
      ...replaceArtefactTags(db, id, slug, normalised, actor),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    await liveHead(db, actor, slug, 'editor', id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return { tags: normalised }
}

export async function renameArtefact(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  slug: string,
  newSlug: string,
  expectedId?: string,
) {
  checkSlug(newSlug)
  const { id } = await liveHead(db, actor, slug, 'manager', expectedId)
  if (slug === newSlug) throw new ArtefactError('invalid_input', 'Choose a different slug')
  const now = Date.now()
  const guarded = guardedActor(actor, 'artefacts', 5)
  try {
    const entry = (
      await db.batch<RevisionEntry>([
        ...guarded.first,
        db
          .prepare(
            `UPDATE artefacts SET slug = ?1, updated_at = MAX(?2, updated_at)
          WHERE id = ?3 AND slug = ?4 AND deleted_at IS NULL AND `.concat(
              guarded.rank,
              ` = 3
          AND NOT EXISTS (SELECT 1 FROM artefact_purges WHERE slug = ?1)
          AND NOT EXISTS (
            SELECT 1 FROM redirects WHERE source_slug = ?1 AND target_artefact_id <> ?3
          )`,
            ),
          )
          .bind(newSlug, now, id, slug, ...guarded.values),
        auditGuarded(db, now, actor.id, 'artefact.rename', { from: slug, to: newSlug }, id),
        db
          .prepare(`INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
          SELECT value, ?2, ?3, '', ?4, ?5 FROM json_each(?1) WHERE changes() = 1
          ON CONFLICT(from_prefix) DO UPDATE SET target_artefact_id = excluded.target_artefact_id,
            target_path = excluded.target_path, created_at = excluded.created_at, created_by = excluded.created_by`)
          .bind(JSON.stringify([`/a/${slug}/`, `/s/${slug}/`]), slug, id, now, actor.id),
        db
          .prepare(
            'DELETE FROM redirects WHERE from_prefix IN (?, ?) AND target_artefact_id = ? AND changes() = 2',
          )
          .bind(`/a/${newSlug}/`, `/s/${newSlug}/`, id),
        computeRevisionEntry(db, id, null),
      ])
    ).at(-1)
    const path = entry?.results[0]?.path
    if (!path) throw new Error('Renamed artefact has no entry file')
    return { url: entryUrl(config.readOrigin, newSlug, path) }
  } catch (error) {
    if (/UNIQUE constraint failed: artefacts\.slug\b/.test(diagnostic(error)))
      throw new ArtefactError('conflict', 'Target slug is unavailable')
    if (!refusedChange(error)) throw error
  }
  // The source slug may be gone, so the rank is read again by artefact ID.
  const current = guardedActor(actor, 'a', 2)
  const rank = await db
    .prepare(
      'SELECT '.concat(current.rank, ' AS rank FROM artefacts a WHERE a.id = ?1 AND a.deleted_at IS NULL'),
    )
    .bind(id, ...current.values)
    .first<number>('rank')
  requireArtefactAccess(rank ?? 0, 'manager')
  throw new ArtefactError('conflict', 'Source slug changed or target slug is unavailable')
}

export async function deleteArtefact(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  expectedId?: string,
) {
  const { id } = await liveHead(db, actor, slug, 'manager', expectedId)
  const now = Date.now()
  const guarded = guardedActor(actor, 'artefacts', 4)
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(
          `UPDATE artefacts SET deleted_at = ?1, updated_at = MAX(?1, updated_at)
        WHERE id = ?2 AND slug = ?3 AND deleted_at IS NULL AND `.concat(guarded.rank, ' = 3'),
        )
        .bind(now, id, slug, ...guarded.values),
      auditGuarded(db, now, actor.id, 'artefact.delete', {}, id),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    await liveHead(db, actor, slug, 'manager', id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return {}
}
