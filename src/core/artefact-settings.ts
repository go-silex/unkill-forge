import type { Runtime } from '../config'
import type { Actor } from './actor-projection'
import { requireArtefactAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, diagnostic, guardedActor, liveHead, normaliseTags } from './artefact-head'
import { replaceArtefactTags } from './artefact-tags'
import { auditGuarded, refusedChange } from './audit'
import { tagFamily } from './catalogue-filter'
import { computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'

// Each settings write below re-checks in its own statement the artefact ID, slug, liveness and the
// rank its decision required, with the same actor facts; a refused write aborts the whole batch
// (`auditGuarded`) and the decision is read again to report it.
type SettingsChange = {
  minimum: 'editor' | 'manager'
  // Fixed SQL, never request input: `?1` is the time; bound `values` start at `?4`.
  set?: string
  where?: string
  values?: (string | number)[]
  action: string
  detail: object
  after?: D1PreparedStatement[]
}
async function changeSettings(
  db: D1Database,
  actor: Actor,
  slug: string,
  id: string,
  { minimum, set, where, values = [], action, detail, after = [] }: SettingsChange,
) {
  const now = Date.now()
  const guarded = guardedActor(actor, 'artefacts', 4 + values.length)
  const assignments = ['updated_at = MAX(?1, updated_at + 1)', ...(set ? [set] : [])].join(', ')
  const guards = [
    'id = ?2 AND slug = ?3 AND deleted_at IS NULL',
    ...(where ? [where] : []),
    guarded.rank.concat(minimum === 'editor' ? ' >= 2' : ' = 3'),
  ].join(' AND ')
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare('UPDATE artefacts SET '.concat(assignments, ' WHERE ', guards))
        .bind(now, id, slug, ...values, ...guarded.values),
      auditGuarded(db, now, actor.id, action, detail, id),
      ...after,
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    await liveHead(db, actor, slug, minimum, id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
}

export async function setArtefactTags(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  tags: string[],
  expectedId?: string,
) {
  const normalised = normaliseTags(tags)
  const { id } = await liveHead(db, actor, slug, 'editor', expectedId)
  await changeSettings(db, actor, slug, id, {
    minimum: 'editor',
    action: 'artefact.tags',
    detail: { tags: normalised },
    after: replaceArtefactTags(db, id, slug, normalised, actor),
  })
  return { tags: normalised }
}

// Replaces the tags that one form of the Details panel shows and keeps every other: those of the family
// with this prefix or, for `null`, those outside every configured family. An unchanged set writes nothing.
export async function setArtefactTagGroup(
  { env: { DB: db }, config: { catalogueFacets: families } }: Runtime,
  actor: Actor,
  slug: string,
  prefix: string | null,
  tags: string[],
  expectedId?: string,
) {
  const inGroup = (tag: string) => (tagFamily(families, tag)?.prefix ?? null) === prefix
  const shown = normaliseTags(tags)
  if (!shown.every(inGroup)) throw new ArtefactError('invalid_input', 'A tag belongs to another family')
  if (prefix !== null && !families.some((family) => family.prefix === prefix))
    throw new ArtefactError('invalid_input', 'Unknown tag family')
  const { id, updatedAt } = await liveHead(db, actor, slug, 'editor', expectedId)
  // Read after the version that the write compares, so a tag changed meanwhile is never lost.
  const { results } = await db
    .prepare('SELECT tag FROM artefact_tags WHERE artefact_id = ? ORDER BY tag')
    .bind(id)
    .all<{ tag: string }>()
  const current = results.map(({ tag }) => tag)
  const next = normaliseTags([...current.filter((tag) => !inGroup(tag)), ...shown])
  if (next.join() !== current.join())
    await changeSettings(db, actor, slug, id, {
      minimum: 'editor',
      where: 'updated_at = ?4',
      values: [updatedAt],
      action: 'artefact.tags',
      detail: { tags: next },
      after: replaceArtefactTags(db, id, slug, next, actor),
    })
  return { tags: next }
}

// `read` is what the caller read before correcting the title: another document may hold the slug since. Every write that can change a title advances `updated_at`, here and in
// `revision-commit.ts`, so it is that document's version. An unchanged title writes nothing.
export async function setArtefactTitle(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  title: string,
  read: { id: string; updatedAt: number },
  expectedId?: string,
) {
  const { id, title: current, updatedAt } = await liveHead(db, actor, slug, 'editor', expectedId)
  if (id !== read.id || updatedAt !== read.updatedAt)
    throw new ArtefactError('conflict', 'The artefact changed since it was read; read it again')
  if (title !== current)
    await changeSettings(db, actor, slug, id, {
      minimum: 'editor',
      set: 'title = ?4',
      where: 'updated_at = ?5',
      values: [title, updatedAt],
      action: 'artefact.title',
      detail: { from: current, to: title },
    })
  return { title }
}

// Archiving takes a document out of the lists (`listedSql`) and changes nothing else: its address,
// readers, links, comments and later publications stay as they are. An unchanged state writes nothing.
export async function setArtefactArchived(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  archived: boolean,
  expectedId?: string,
) {
  const { id, archivedAt } = await liveHead(db, actor, slug, 'manager', expectedId)
  if ((archivedAt !== null) !== archived)
    await changeSettings(db, actor, slug, id, {
      minimum: 'manager',
      set: archived ? 'archived_at = ?1' : 'archived_at = NULL',
      where: archived ? 'archived_at IS NULL' : 'archived_at IS NOT NULL',
      action: archived ? 'artefact.archive' : 'artefact.unarchive',
      detail: {},
    })
  return { archived }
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
  await changeSettings(db, actor, slug, id, {
    minimum: 'manager',
    set: 'deleted_at = ?1',
    action: 'artefact.delete',
    detail: {},
  })
  return {}
}
