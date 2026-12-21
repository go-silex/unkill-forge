import type { Runtime } from '../config'
import { MAX_ARTEFACT_FILES } from '../settings'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, activeInternalSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type Audience, checkGrantWrite, prepareAudience } from './artefact-grants'
import {
  type ArtefactHead,
  checkArtefactId,
  checkPath,
  checkRevision,
  checkSlug,
  conflict,
  diagnostic,
  type ArtefactFile as File,
  findFile,
  head,
  liveAdminSql,
  liveHead,
  normaliseTags,
  tooLarge,
} from './artefact-head'
import { replaceArtefactTags } from './artefact-tags'
import { blobText, contentType, MAX_TEXT_BYTES, storeBlobs } from './blobs'
import { auditChange, type Member } from './index'
import { trimLookahead } from './pagination'
import { redirectPrefix } from './read-path'
import { commitRevision, revisionCommitConflict } from './revision-commit'
import { computeRevisionEntry, entryUrl, type RevisionEntry } from './revision-entry'
import { normaliseNotes, type RevisionNotesInput } from './revision-notes'

export {
  type EligibleOwner,
  type InactiveOwnerArtefact,
  listEligibleOwners,
  listInactiveOwners,
  setAudience,
  setVisibility,
  transferArtefact,
} from './artefact-audience'
export { canonicalRead, shareRead } from './artefact-delivery'
export { checkPath, checkSlug, decodeCursor } from './artefact-head'
export { listArtefacts } from './artefact-list'
export {
  type ArtefactDetails,
  canReadArtefact,
  getArtefact,
  getArtefactDetails,
  listRevisions,
  readFile,
} from './artefact-queries'
export {
  AccessConfirmationError,
  createShareLink,
  getShareLink,
  listShareLinks,
  revokeAllShareLinks,
  revokeShareLink,
} from './share-management'

type InlineFile = { path: string; content: string; encoding?: 'utf8' | 'base64'; type?: string }
type Publish = {
  slug: string
  title?: string
  tags?: string[]
  audience?: Audience
  files: (InlineFile | { path: string; uploadId: string })[]
  mode: 'merge' | 'replace'
  delete?: string[]
  expectedRevision?: number
  message?: string
  notes?: RevisionNotesInput | null
}

// Also used by the MCP adapter before Zod walks entries in either array.
export function checkPublishArrayLengths(args: { files?: unknown; delete?: unknown }) {
  for (const array of [args.files, args.delete]) {
    if (Array.isArray(array) && array.length > MAX_ARTEFACT_FILES) {
      throw tooLarge('Input array length', MAX_ARTEFACT_FILES)
    }
  }
}

function inlineBytes(file: InlineFile, remaining: number, limit: number): Uint8Array {
  if (file.encoding !== 'base64') {
    if (!file.content.isWellFormed())
      throw new ArtefactError('invalid_input', 'UTF-8 content contains a lone surrogate')
    if (file.content.length > remaining) throw tooLarge('Decoded inline bytes', limit)
    const bytes = new TextEncoder().encode(file.content)
    if (bytes.length > remaining) throw tooLarge('Decoded inline bytes', limit)
    return bytes
  }
  const content = file.content
  const padding = content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0
  if (Math.floor(((content.length - padding) * 3) / 4) > remaining)
    throw tooLarge('Decoded inline bytes', limit)
  let decoded: string
  try {
    if (/[^A-Za-z0-9+/=]/.test(content)) throw new Error('Invalid base64 alphabet')
    decoded = atob(content)
  } catch {
    throw new ArtefactError('invalid_input', 'Invalid base64 file content')
  }
  if (decoded.length > remaining) throw tooLarge('Decoded inline bytes', limit)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return bytes
}

export async function restoreRevision(
  runtime: Runtime,
  actor: Actor,
  slug: string,
  source: number,
  ctx?: ExecutionContext,
  expectedId?: string,
) {
  const {
    env: { DB: db },
    config,
  } = runtime
  const { id, revision: current } = await liveHead(db, actor, slug, 'editor', expectedId)
  if (
    source <= current - config.revisionRetention ||
    source > current ||
    !(await db
      .prepare('SELECT 1 FROM revisions WHERE artefact_id = ? AND number = ?')
      .bind(id, source)
      .first())
  )
    throw new ArtefactError('not_found', 'Revision not found')
  try {
    const { revision } = await commitRevision(
      runtime,
      actor,
      {
        id,
        slug,
        current,
        source,
        action: 'artefact.restore_revision',
      },
      ctx,
    )
    return { revision }
  } catch (error) {
    if (!revisionCommitConflict(error)) throw error
    const currentHead = await liveHead(db, actor, slug, 'editor', id)
    throw conflict(currentHead.revision)
  }
}

export async function publish(
  runtime: Runtime,
  actor: Actor,
  input: Publish,
  ctx?: ExecutionContext,
  expectedArtefactId?: string,
) {
  requireMember(actor)
  const {
    env: { DB: db, BLOBS: blobs },
    config,
  } = runtime
  checkSlug(input.slug)
  if (isDelegated(actor) && input.audience?.groups)
    throw new ArtefactError('invalid_input', 'Group grants change through the audience operation')
  const audience = input.audience === undefined ? undefined : prepareAudience(input.audience)
  let artefact = await head(db, input.slug, actor)
  const minimum = audience === undefined ? 'editor' : 'manager'
  checkPublishAccess(actor, artefact, minimum, expectedArtefactId)
  if (
    !artefact &&
    (await db
      .prepare('SELECT 1 FROM reserved_lifecycle_slugs WHERE slug = ? LIMIT 1')
      .bind(input.slug)
      .first())
  )
    throw new ArtefactError('conflict', 'The slug is unavailable')
  const maxFiles = config.maxFilesPerArtefact
  const maxBytes = config.maxInlineBytes
  checkPublishArrayLengths(input)
  const tags = input.tags === undefined ? undefined : normaliseTags(input.tags)
  const notes = input.notes === undefined ? undefined : normaliseNotes(input.notes)

  const deletes = new Set(input.delete)
  for (const path of deletes) checkPath(path)
  const changedPaths = new Set<string>()
  const pending: { path: string; type: string; bytes: Uint8Array }[] = []
  const uploaded: { path: string; uploadId: string }[] = []
  let remaining = maxBytes
  for (const file of input.files) {
    checkPath(file.path)
    if (changedPaths.has(file.path) || deletes.has(file.path)) {
      throw new ArtefactError(
        'invalid_input',
        'A path cannot be published twice or published and deleted together',
      )
    }
    changedPaths.add(file.path)
    if ('uploadId' in file) {
      uploaded.push(file)
      continue
    }
    const bytes = inlineBytes(file, remaining, maxBytes)
    remaining -= bytes.length
    pending.push({ path: file.path, type: file.type ?? contentType(file.path), bytes })
  }
  const newFiles: File[] = []
  let epoch: number | undefined
  for (let attempt = 0; ; attempt++) {
    const current = artefact?.revision ?? 0
    checkRevision(input.expectedRevision, current)
    const id = artefact?.id ?? crypto.randomUUID()
    const merge = artefact !== null && input.mode === 'merge'
    const carry: string[] = []
    if (merge || deletes.size > 0) {
      const { results } = await db
        .prepare('SELECT path FROM files WHERE artefact_id = ? AND revision = ?')
        .bind(id, current)
        .all<Pick<File, 'path'>>()
      let removed = 0
      for (const { path } of results) {
        if (deletes.has(path)) removed++
        else if (merge && !changedPaths.has(path)) carry.push(path)
      }
      if (removed !== deletes.size)
        throw new ArtefactError('invalid_input', 'Cannot delete a path absent from the head')
    }
    const count = changedPaths.size + carry.length
    if (count === 0) throw new ArtefactError('invalid_input', 'The revision must contain at least one file')
    if (count > maxFiles) throw tooLarge('File count', maxFiles)

    if (pending.length > 0) {
      // Snapshot before storage: a claim that came and went since dedup still invalidates this write.
      epoch =
        (await db.prepare('SELECT epoch FROM blob_purge_epoch WHERE singleton = 1').first<number>('epoch')) ??
        undefined
      if (epoch === undefined) throw new Error('Missing blob purge epoch')
      const limit = config.maxBlobWritesPerCall
      const hashes = await storeBlobs(db, blobs, pending, limit)
      if (!hashes) {
        throw new ArtefactError(
          'too_large',
          `More than ${limit} new blobs would be written; split into several merge publishes`,
        )
      }
      for (const [index, { path, type, bytes }] of pending.entries()) {
        newFiles.push({ path, type, size: bytes.length, sha256: hashes[index] })
      }
      pending.length = 0
    }
    try {
      return await commitRevision(
        runtime,
        actor,
        {
          id,
          slug: input.slug,
          current,
          title: input.title,
          tags,
          audience,
          message: input.message,
          action: 'artefact.publish',
          mode: input.mode,
          carry,
          newFiles,
          uploaded,
          epoch,
          notes,
        },
        ctx,
      )
    } catch (error) {
      checkGrantWrite(error)
      if (uploaded.length > 0 && /NOT NULL constraint failed: files\.sha256\b/.test(diagnostic(error))) {
        throw new ArtefactError('not_found', 'Stored upload not found for this file')
      }
      if (/(?:UNIQUE|NOT NULL) constraint failed: artefacts\.slug\b/.test(diagnostic(error))) {
        const latest = await head(db, input.slug, actor)
        if (latest) {
          // A competing creation always conflicts, but must not disclose a hidden head.
          if (latest.rank > 0) throw conflict(latest.revision)
          throw new ArtefactError('conflict', 'The slug is unavailable')
        }
        const facts = actorFacts(actor)
        const internal = await db
          .prepare('SELECT 1 WHERE '.concat(activeInternalSql('?1', facts === undefined ? undefined : '?2')))
          .bind(actor.id, ...(facts === undefined ? [] : [facts]))
          .first()
        if (!internal) throw new ArtefactError('forbidden', 'An active internal member is required')
        throw new ArtefactError('conflict', 'The slug is unavailable')
      }
      if (!revisionCommitConflict(error)) throw error
      const latest = await head(db, input.slug, actor)
      checkPublishAccess(actor, latest, minimum, expectedArtefactId)
      if (
        !artefact ||
        input.expectedRevision !== undefined ||
        attempt === 3 ||
        latest?.id !== id ||
        latest.revision === current
      ) {
        throw conflict(latest?.revision ?? 0)
      }
      artefact = latest
    }
  }
}
function checkPublishAccess(
  actor: Actor,
  artefact: ArtefactHead | null,
  minimum: 'editor' | 'manager',
  expectedId?: string,
) {
  if (expectedId !== undefined && (!artefact || artefact.deletedAt !== null))
    throw new ArtefactError('not_found', 'Artefact not found')
  if (!artefact) {
    requireMember(actor, 'internal')
    return
  }
  if (artefact.deletedAt !== null) {
    if (artefact.canTransfer)
      throw new ArtefactError('conflict', 'This slug belongs to a deleted artefact', {
        currentRevision: artefact.revision,
      })
    throw new ArtefactError('conflict', 'The slug is unavailable')
  }
  requireArtefactAccess(artefact.rank, minimum, expectedId === undefined)
  checkArtefactId(artefact, expectedId)
}
export async function editNotes(
  runtime: Runtime,
  actor: Actor,
  input: { slug: string; notes: RevisionNotesInput | null; expectedRevision: number; message?: string },
  ctx?: ExecutionContext,
) {
  const db = runtime.env.DB
  const artefact = await liveHead(db, actor, input.slug, 'editor')
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)
    throw new ArtefactError('invalid_input', 'expectedRevision must be a positive integer')
  checkRevision(input.expectedRevision, artefact.revision)
  if (input.message !== undefined && (typeof input.message !== 'string' || input.message.length > 1_000))
    throw new ArtefactError('invalid_input', 'Invalid message')
  const notes = normaliseNotes(input.notes)
  try {
    const { revision } = await commitRevision(
      runtime,
      actor,
      {
        id: artefact.id,
        slug: input.slug,
        current: artefact.revision,
        notes,
        message: input.message,
        action: 'artefact.notes',
      },
      ctx,
    )
    return { revision }
  } catch (error) {
    if (!revisionCommitConflict(error)) throw error
    const currentHead = await liveHead(db, actor, input.slug, 'editor', artefact.id)
    throw conflict(currentHead.revision)
  }
}

export async function editFile(
  runtime: Runtime,
  actor: Actor,
  input: {
    slug: string
    path: string
    oldText: string
    newText: string
    expectedRevision: number
    replaceAll?: boolean
  },
  ctx?: ExecutionContext,
) {
  checkPath(input.path)
  const { DB: db, BLOBS: blobs } = runtime.env
  const artefact = await liveHead(db, actor, input.slug, 'editor')
  checkRevision(input.expectedRevision, artefact.revision)
  if (!input.oldText.isWellFormed() || !input.newText.isWellFormed()) {
    throw new ArtefactError('invalid_input', 'oldText and newText must not contain lone surrogates')
  }
  if (!input.oldText) throw new ArtefactError('invalid_input', 'oldText must not be empty', { matches: 0 })
  const file = await findFile(db, artefact.id, artefact.revision, input.path)
  const inlineLimit = runtime.config.maxInlineBytes
  if (file.size > inlineLimit) throw tooLarge('File size', inlineLimit)
  const result = await blobText(blobs, file)
  if (result.reason === 'text_too_large') throw tooLarge('Text file size', MAX_TEXT_BYTES)
  if (result.text === undefined)
    throw new ArtefactError('invalid_input', `File cannot be edited as text: ${result.reason}`)
  const { text } = result
  let matches = 0
  for (
    let at = text.indexOf(input.oldText);
    at !== -1;
    at = text.indexOf(input.oldText, at + input.oldText.length)
  ) {
    if (++matches > 10_000) break
  }
  if (matches > 10_000) {
    throw new ArtefactError(
      'invalid_input',
      `Found at least ${matches} matches; edit_file allows at most 10,000. Use publish instead`,
      {
        matches,
      },
    )
  }
  if (matches === 0 || (matches > 1 && !input.replaceAll)) {
    throw new ArtefactError(
      'invalid_input',
      `Found ${matches} matches; expected ${input.replaceAll ? 'at least one' : 'exactly one'}`,
      { matches },
    )
  }
  // Bound expansion before creating the replacement string; publish checks exact UTF-8 bytes.
  if (text.length + matches * (input.newText.length - input.oldText.length) > inlineLimit) {
    throw tooLarge('Decoded inline bytes', inlineLimit)
  }
  const content = text.replaceAll(input.oldText, () => input.newText)
  let hasCharset = false
  // Consume whole parameter values, including quoted semicolons.
  let type = file.type.replace(/;[ \t]*([^=;]+)=(?:"(?:[^"\\]|\\.)*"|[^;]*)/g, (param, name: string) => {
    if (name.toLowerCase() !== 'charset') return param
    if (hasCharset) return ''
    hasCharset = true
    return '; charset=utf-8'
  })
  if (!hasCharset) type += '; charset=utf-8'
  return publish(
    runtime,
    actor,
    {
      slug: input.slug,
      files: [{ path: input.path, content, type }],
      mode: 'merge',
      expectedRevision: input.expectedRevision,
    },
    ctx,
    artefact.id,
  )
}

export async function setArtefactTags(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  tags: string[],
  expectedId?: string,
) {
  const normalised = normaliseTags(tags)
  const { id } = await liveHead(db, member, slug, 'editor', expectedId)
  const now = Date.now()
  const [result] = await db.batch([
    db
      .prepare(
        `UPDATE artefacts SET updated_at = MAX(?1, updated_at)
      WHERE id = ?2 AND slug = ?3 AND deleted_at IS NULL AND `.concat(
          accessRankSql('artefacts', '?4'),
          ' >= 2',
        ),
      )
      .bind(now, id, slug, member.id),
    auditChange(db, now, member.id, 'artefact.tags', { tags: normalised }, id),
    ...replaceArtefactTags(db, id, slug, normalised, member.id),
  ])
  if (result.meta.changes !== 1) {
    await liveHead(db, member, slug, 'editor', id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return { tags: normalised }
}

export async function renameArtefact(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  slug: string,
  newSlug: string,
  expectedId?: string,
) {
  checkSlug(newSlug)
  const { id } = await liveHead(db, member, slug, 'manager', expectedId)
  if (slug === newSlug) throw new ArtefactError('invalid_input', 'Choose a different slug')
  const now = Date.now()
  try {
    const [rename, , , , entry] = await db.batch<RevisionEntry>([
      db
        .prepare(
          `UPDATE artefacts SET slug = ?1, updated_at = MAX(?2, updated_at)
          WHERE id = ?3 AND slug = ?4 AND deleted_at IS NULL AND `.concat(
            accessRankSql('artefacts', '?5'),
            ` = 3
          AND NOT EXISTS (SELECT 1 FROM artefact_purges WHERE slug = ?1)
          AND NOT EXISTS (
            SELECT 1 FROM redirects WHERE source_slug = ?1 AND target_artefact_id <> ?3
          )`,
          ),
        )
        .bind(newSlug, now, id, slug, member.id),
      auditChange(db, now, member.id, 'artefact.rename', { from: slug, to: newSlug }, id),
      db
        .prepare(`INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
          SELECT value, ?2, ?3, '', ?4, ?5 FROM json_each(?1) WHERE changes() = 1
          ON CONFLICT(from_prefix) DO UPDATE SET target_artefact_id = excluded.target_artefact_id,
            target_path = excluded.target_path, created_at = excluded.created_at, created_by = excluded.created_by`)
        .bind(JSON.stringify([`/a/${slug}/`, `/s/${slug}/`]), slug, id, now, member.id),
      db
        .prepare(
          'DELETE FROM redirects WHERE from_prefix IN (?, ?) AND target_artefact_id = ? AND changes() = 2',
        )
        .bind(`/a/${newSlug}/`, `/s/${newSlug}/`, id),
      computeRevisionEntry(db, id, null),
    ])
    if (rename.meta.changes !== 1) {
      const current = await db
        .prepare(
          'SELECT '.concat(
            accessRankSql('a', '?2'),
            ' AS rank FROM artefacts a WHERE a.id = ?1 AND a.deleted_at IS NULL',
          ),
        )
        .bind(id, member.id)
        .first<number>('rank')
      requireArtefactAccess(current ?? 0, 'manager')
      throw new ArtefactError('conflict', 'Source slug changed or target slug is unavailable')
    }
    const path = entry.results[0]?.path
    if (!path) throw new Error('Renamed artefact has no entry file')
    return { url: entryUrl(config.readOrigin, newSlug, path) }
  } catch (error) {
    if (/UNIQUE constraint failed: artefacts\.slug\b/.test(diagnostic(error)))
      throw new ArtefactError('conflict', 'Target slug is unavailable')
    throw error
  }
}

export async function deleteArtefact(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  expectedId?: string,
) {
  const { id } = await liveHead(db, member, slug, 'manager', expectedId)
  const now = Date.now()
  const [deleted] = await db.batch([
    db
      .prepare(
        `UPDATE artefacts SET deleted_at = ?1, updated_at = MAX(?1, updated_at)
        WHERE id = ?2 AND slug = ?3 AND deleted_at IS NULL AND `.concat(
          accessRankSql('artefacts', '?4'),
          ' = 3',
        ),
      )
      .bind(now, id, slug, member.id),
    auditChange(db, now, member.id, 'artefact.delete', {}, id),
  ])
  if (deleted.meta.changes !== 1) {
    await liveHead(db, member, slug, 'manager', id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return {}
}

export const deletedRetentionMs = 30 * 24 * 60 * 60 * 1_000

export async function listDeletedArtefacts(
  { env: { DB: db } }: Runtime,
  member: Member,
  after = '',
  now = Date.now(),
) {
  requireMember(member, 'admin')
  const { results: artefacts } = await db
    .prepare(
      `SELECT a.id, a.slug, a.title, a.deleted_at AS deletedAt,
      p.artefact_id IS NOT NULL AS purging, p.artefact_id IS NULL AND a.deleted_at > ?2 AS restorable
    FROM artefacts a LEFT JOIN artefact_purges p ON p.artefact_id = a.id
    WHERE a.deleted_at IS NOT NULL AND a.slug > ?1 AND `.concat(
        liveAdminSql('?3'),
        `
    UNION ALL
    SELECT p.artefact_id, p.slug, NULL, NULL, 1, 0 FROM artefact_purges p
    WHERE p.slug > ?1 AND NOT EXISTS (SELECT 1 FROM artefacts WHERE id = p.artefact_id)
      AND `,
        liveAdminSql('?3'),
        ' ORDER BY slug LIMIT 51',
      ),
    )
    .bind(after, now - deletedRetentionMs, member.id)
    .all<{
      id: string
      slug: string
      title: string | null
      deletedAt: number | null
      purging: number
      restorable: number
    }>()
  const last = trimLookahead(artefacts, 50)
  return {
    artefacts: artefacts.map((row) => ({ ...row, purging: !!row.purging, restorable: !!row.restorable })),
    nextCursor: last?.slug,
  }
}

export async function restoreDeletedArtefact(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  expectedId?: string,
) {
  requireMember(member, 'admin')
  checkSlug(slug)
  const artefact = await head(db, slug, member)
  if (!artefact || artefact.deletedAt === null)
    throw new ArtefactError('not_found', 'Deleted artefact not found')
  checkArtefactId(artefact, expectedId)
  const now = Date.now()
  const [restored] = await db.batch([
    db
      .prepare(
        `UPDATE artefacts SET deleted_at = NULL, updated_at = MAX(?1, updated_at)
        WHERE id = ?2 AND deleted_at = ?3 AND deleted_at > ?4 AND slug = ?5 AND `.concat(
          liveAdminSql('?6'),
          `
        AND NOT EXISTS (SELECT 1 FROM artefact_purges WHERE artefact_id = ?2)`,
        ),
      )
      .bind(now, artefact.id, artefact.deletedAt, now - deletedRetentionMs, slug, member.id),
    auditChange(db, now, member.id, 'artefact.restore_deleted', {}, artefact.id),
  ])
  if (restored.meta.changes !== 1) throw new ArtefactError('conflict', 'The artefact is no longer restorable')
  return {}
}

export const redirectBatchLimit = 50

export async function listRedirects({ env: { DB: db } }: Runtime, member: Member, after = '') {
  requireMember(member, 'admin')
  const { results: redirects } = await db
    .prepare(
      `SELECT r.from_prefix AS fromPrefix,
      substr(r.from_prefix, 1, 3) || a.slug || '/' || r.target_path AS toPrefix,
      r.created_at AS createdAt, creator.name AS creatorName
    FROM redirects r JOIN artefacts a ON a.id = r.target_artefact_id
    LEFT JOIN members creator ON creator.id = r.created_by
    WHERE r.from_prefix > ?1 AND `.concat(liveAdminSql('?2'), ' ORDER BY r.from_prefix LIMIT 51'),
    )
    .bind(after, member.id)
    .all<{ fromPrefix: string; toPrefix: string; createdAt: number; creatorName: string | null }>()
  return { redirects, nextCursor: trimLookahead(redirects, 50)?.fromPrefix }
}

export async function setRedirects(
  { env: { DB: db } }: Runtime,
  member: Member,
  { add, remove }: { add: { fromPrefix: string; toPrefix: string }[]; remove: string[] },
) {
  requireMember(member, 'admin')
  if (add.length > redirectBatchLimit || remove.length > redirectBatchLimit)
    throw tooLarge('Redirect batch', redirectBatchLimit)
  if (add.length === 0 && remove.length === 0) return {}
  const seen = new Set<string>()
  const additions = add.map(({ fromPrefix, toPrefix }) => {
    const from = redirectPrefix(fromPrefix)
    const to = redirectPrefix(toPrefix)
    if (!from || !to || from.kind !== to.kind || from.slug === to.slug || seen.has(fromPrefix))
      throw new ArtefactError(
        'invalid_input',
        'Supply unique prefixes within one namespace and different slugs',
      )
    seen.add(fromPrefix)
    return [fromPrefix, from.slug, to.slug, toPrefix.slice(to.slug.length + 4)]
  })
  if (remove.some((prefix) => !redirectPrefix(prefix)))
    throw new ArtefactError('invalid_input', 'Invalid redirect prefix')
  const now = Date.now()
  try {
    const [, , audit] = await db.batch([
      db
        .prepare(
          'DELETE FROM redirects WHERE from_prefix IN (SELECT value FROM json_each(?1)) AND '.concat(
            liveAdminSql('?2'),
          ),
        )
        .bind(JSON.stringify(remove), member.id),
      db
        .prepare(
          `INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
          SELECT json_extract(p.value, '$[0]'), json_extract(p.value, '$[1]'),
            (SELECT id FROM artefacts WHERE slug = json_extract(p.value, '$[2]') AND deleted_at IS NULL),
            json_extract(p.value, '$[3]'), ?1, ?2 FROM json_each(?3) p WHERE `.concat(
            liveAdminSql('?2'),
            `
          ON CONFLICT(from_prefix) DO UPDATE SET target_artefact_id = excluded.target_artefact_id,
            target_path = excluded.target_path, created_at = excluded.created_at, created_by = excluded.created_by`,
          ),
        )
        .bind(now, member.id, JSON.stringify(additions)),
      db
        .prepare(
          `INSERT INTO audit_log (id, at, member_id, action, detail_json)
          SELECT ?1, ?2, ?3, 'redirects.set', ?4 WHERE `.concat(liveAdminSql('?3')),
        )
        .bind(crypto.randomUUID(), now, member.id, JSON.stringify({ add, remove })),
    ])
    if (audit.meta.changes !== 1) throw new ArtefactError('forbidden', 'An active admin is required')
  } catch (error) {
    if (/NOT NULL constraint failed: redirects\.target_artefact_id\b/.test(diagnostic(error)))
      throw new ArtefactError('not_found', 'Redirect target must be a live artefact')
    throw error
  }
  return {}
}
