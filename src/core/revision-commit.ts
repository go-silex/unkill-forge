import type { Config, Runtime } from '../config'
import { type Actor, actorFacts, isContextual, isDelegated } from './actor-projection'
import { accessRankSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import {
  type AudienceState,
  audienceStateSql,
  auditAudience,
  type PreparedAudience,
  parseGroupGrants,
  replaceGroupGrants,
} from './artefact-grants'
import { type ArtefactFile, diagnostic } from './artefact-head'
import { type ContextualCreator, insertArtefact, isCreator } from './artefact-insert'
import { replaceArtefactTags } from './artefact-tags'
import { ExternalSharingError, externalOpeningGuard, refusedOpening } from './external-sharing'
import { auditChange } from './index'
import { type Receipt, receiptChunks, usableUploadSql } from './publication-files'
import { cacheRevisionEntries, computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'
import { expiredRevisionSql, supersededBefore } from './revision-expiry'
import type { StoredNotes } from './revision-notes'

type Publication = {
  action: 'artefact.publish'
  mode: 'merge' | 'replace'
  title?: string
  tags?: string[]
  audience?: PreparedAudience
  carry: string[]
  newFiles: ArtefactFile[]
  uploaded: Receipt[]
  epoch?: number
  // When `stageFiles` admitted the receipts of this attempt; without it, they are judged at the commit.
  admittedAt?: number
  notes?: StoredNotes | null
}

const pruneExpired = [
  'DELETE FROM revisions WHERE artefact_id = ?1 AND number IN (',
  'SELECT r.number FROM revisions r WHERE r.artefact_id = ?1 AND',
  expiredRevisionSql('r', '?2', '?3', '?4'),
  'ORDER BY r.number LIMIT 2)',
].join(' ')

type Commit = {
  id: string
  slug: string
  current: number
  message?: string
} & (
  | Publication
  | { action: 'artefact.restore_revision'; source: number }
  | { action: 'artefact.notes'; notes: StoredNotes | null }
)

const storedContextSql = '(SELECT context_ref FROM artefacts WHERE id = ?6 AND context_instance = ?4)'

function appendPublicationFiles(
  db: D1Database,
  statements: D1PreparedStatement[],
  member: Actor | ContextualCreator,
  revision: number,
  { id, slug, current, carry, newFiles, uploaded, admittedAt }: Commit & Publication,
) {
  // Keep the number of statements and size of each bound JSON value bounded.
  for (let start = 0; start < carry.length; start += 512) {
    statements.push(
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          SELECT artefact_id, ?, path, sha256, size, content_type FROM files WHERE artefact_id = ? AND revision = ?
          AND path IN (SELECT value FROM json_each(?))`)
        .bind(revision, id, current, JSON.stringify(carry.slice(start, start + 512))),
    )
  }
  for (let start = 0; start < newFiles.length; start += 256) {
    statements.push(
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          SELECT ?, ?, json_extract(value, '$.path'), json_extract(value, '$.sha256'),
            json_extract(value, '$.size'), json_extract(value, '$.type') FROM json_each(?)`)
        .bind(id, revision, JSON.stringify(newFiles.slice(start, start + 256))),
    )
  }
  // A creator settled the context; a revision under contract version 2 takes the one stored with its
  // document, read here so that uploads prepared elsewhere for the same slug are refused.
  const [context, bound] = isCreator(member)
    ? ['?4', member.context]
    : isDelegated(member) && isContextual(member)
      ? [storedContextSql, member.delegated.instance]
      : ['?4', null]
  for (const chunk of receiptChunks(uploaded)) {
    // Invalid receipts abort the entire revision, including earlier chunks.
    statements.push(
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          SELECT ?6, ?7, json_extract(entry.value, '$.path'), u.sha256, u.size, u.content_type
          FROM json_each(?1) AS entry LEFT JOIN uploads AS u ON ${usableUploadSql(context)}`)
        .bind(chunk, slug, member.id, bound, admittedAt ?? null, id, revision),
      db
        .prepare(`UPDATE uploads SET state = 'consumed'
          WHERE upload_id IN (SELECT json_extract(value, '$.uploadId') FROM json_each(?))`)
        .bind(chunk),
    )
  }
}

// Standalone, the guards read the member from D1 in this batch. Delegated, they evaluate the
// publishing operation's facts (bound as ?11 and ?6); the batch first ensures the attribution
// reference it writes. Either way a failed guard writes nothing. A contextual creator only creates: its
// operation settled the context and audience, and the document row is its own, inserted by this batch.
function revisionBatch(
  db: D1Database,
  member: Actor | ContextualCreator,
  commit: Commit,
  revision: number,
  config: Config,
) {
  const { id, slug, current, message, action } = commit
  const { title, tags, audience, epoch } = action === 'artefact.publish' ? commit : {}
  const source =
    action === 'artefact.restore_revision' ? commit.source : action === 'artefact.notes' ? current : undefined
  const notes = action === 'artefact.restore_revision' ? undefined : commit.notes
  const internalAccess = audience?.internalAccess ?? null
  const groupsJson = audience?.groupsJson ?? null
  const now = Date.now()
  // A protected opening allowed while this batch waits must not outlive its revision, so delegated
  // retention counts from the commit itself.
  const createdAt =
    config.authority.mode === 'delegated' ? "MAX(?7, CAST(unixepoch('subsec') * 1000 AS INTEGER))" : '?7'
  const creator = isCreator(member)
  if (creator && current !== 0) throw new Error('A contextual creator only creates')
  const facts = creator ? undefined : actorFacts(member)
  const statements = []
  if (creator) statements.push(member.ensure)
  else if (isDelegated(member)) {
    // Delegated group grants have their own writes; local groups confer nothing in this mode.
    if (groupsJson !== null) throw new ArtefactError('invalid_input', 'Local group grants are unavailable')
    statements.push(member.delegated.ensure)
  }
  if (current === 0) statements.push(...insertArtefact(db, member, { id, slug, title: title ?? slug, now }))
  // A failed guard aborts the entire batch via the NOT NULL constraint, before any files are inserted.
  statements.push(
    db
      .prepare(
        `INSERT INTO revisions (artefact_id, number, created_by, created_at, message)
        VALUES (CASE WHEN EXISTS (
          SELECT 1 FROM artefacts a WHERE a.id = ?1 AND a.slug = ?2 AND a.current_revision = ?3
            AND a.deleted_at IS NULL AND `.concat(
          creator ? '3' : accessRankSql('a', '?6', facts === undefined ? undefined : '?11'),
          ` >= ?10
        ) AND (?4 IS NULL OR ?4 = (SELECT epoch FROM blob_purge_epoch WHERE singleton = 1))
        AND (?9 IS NULL OR EXISTS (SELECT 1 FROM revisions WHERE artefact_id = ?1 AND number = ?9))
        THEN ?1 END, ?5, ?6, `,
          createdAt,
          ', ?8)',
        ),
      )
      .bind(
        id,
        slug,
        current,
        epoch ?? null,
        revision,
        member.id,
        now,
        message ?? null,
        source ?? null,
        audience === undefined ? 2 : 3,
        ...(facts === undefined ? [] : [facts]),
      ),
  )
  // After the revision's own guard, so a conflict or missing rank is reported as such.
  const opening = creator
    ? null
    : externalOpeningGuard(db, config, member, id, { localGroups: groupsJson, internalAccess })
  if (opening) statements.push(opening)
  if (action === 'artefact.publish') {
    appendPublicationFiles(db, statements, member, revision, commit)
  } else {
    statements.push(
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          SELECT artefact_id, ?, path, sha256, size, content_type FROM files
          WHERE artefact_id = ? AND revision = ?`)
        .bind(revision, id, source),
    )
  }
  if (notes === undefined) {
    statements.push(
      db
        .prepare(`INSERT INTO revision_notes (artefact_id, revision, global_md, slides_json)
        SELECT artefact_id, ?, global_md, slides_json FROM revision_notes
        WHERE artefact_id = ? AND revision = ?`)
        .bind(revision, id, source ?? current),
    )
  } else if (notes !== null) {
    statements.push(
      db
        .prepare(`INSERT INTO revision_notes (artefact_id, revision, global_md, slides_json)
        VALUES (?, ?, ?, ?)`)
        .bind(id, revision, notes.global, notes.slidesJson),
    )
  }
  if (audience && (internalAccess !== null || groupsJson !== null)) {
    const audienceWrite = { id, actorId: member.id, now }
    statements.push(auditAudience(db, audienceWrite, audience))
    if (groupsJson !== null) statements.push(...replaceGroupGrants(db, audienceWrite, groupsJson))
  }
  statements.push(
    db
      .prepare(`UPDATE artefacts SET current_revision = ?, title = COALESCE(?, title),
        internal_access = COALESCE(?, internal_access), updated_at = MAX(?, updated_at) WHERE id = ?`)
      .bind(revision, title ?? null, internalAccess, now, id),
    action === 'artefact.notes'
      ? auditChange(db, now, member.id, action, { revision }, id)
      : db
          .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
          SELECT ?, ?, ?, ?, ?, json_set(?, '$.hasNotes',
            json(CASE WHEN EXISTS (SELECT 1 FROM revision_notes WHERE artefact_id = ? AND revision = ?)
              THEN 'true' ELSE 'false' END)) WHERE changes() = 1`)
          .bind(
            crypto.randomUUID(),
            now,
            member.id,
            action,
            id,
            JSON.stringify(
              action === 'artefact.restore_revision'
                ? { revision, source }
                : { revision, mode: commit.mode, tags, ...(creator && { context: member.context }) },
            ),
            id,
            revision,
          ),
    ...(tags === undefined ? [] : replaceArtefactTags(db, id, slug, tags)),
    db.prepare(pruneExpired).bind(id, revision, config.revisionRetention, supersededBefore(config, now)),
    computeRevisionEntry(db, id, revision),
  )
  return statements
}

export async function commitRevision(
  { env: { DB: db }, config, onRevisionCommitted }: Runtime,
  member: Actor | ContextualCreator,
  commit: Commit,
  ctx?: ExecutionContext,
) {
  const { id, slug, current } = commit
  const revision = current + 1
  const statements = revisionBatch(db, member, commit, revision, config)
  const returnAudience = commit.action === 'artefact.publish' && commit.audience !== undefined
  const entryIndex = statements.length - 1
  if (returnAudience) statements.push(db.prepare(audienceStateSql).bind(id))
  const results = await db.batch<RevisionEntry | AudienceState>(statements).catch((error: unknown) => {
    throw refusedOpening(error) ? new ExternalSharingError() : error
  })
  const entry = results[entryIndex]?.results[0]
  if (!entry || !('path' in entry) || !entry.path) throw new Error('Committed revision has no entry file')
  const { path } = entry
  onRevisionCommitted?.(id, revision)
  await cacheRevisionEntries(db, [{ id, revision, path }], ctx)
  const result = { url: entryUrl(config.readOrigin, slug, path), revision }
  if (!returnAudience) return result
  const state = results[entryIndex + 1]?.results[0]
  if (!state || !('groupsJson' in state)) throw new Error('Committed revision has no audience')
  // Local grants confer nothing on a delegated actor and are never shown to one (as `get_artefact`).
  if (isCreator(member)) throw new Error('A contextual creator has its own audience')
  if (isDelegated(member)) return { ...result, audience: { internalAccess: state.internalAccess } }
  return {
    ...result,
    audience: { internalAccess: state.internalAccess, groups: parseGroupGrants(state.groupsJson) },
  }
}

// Callers decide whether a lost compare-and-set permits a retry.
export function revisionCommitConflict(error: unknown) {
  return /(?:NOT NULL constraint failed: revisions\.artefact_id|forge blob purge in progress)\b/.test(
    diagnostic(error),
  )
}
