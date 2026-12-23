import type { Runtime } from '../config'
import { MAX_ARTEFACT_FILES } from '../settings'
import { type Actor, actorFacts, isContextual, isDelegated } from './actor-projection'
import { activeInternalSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError, HiddenArtefactError } from './artefact-error'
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
  guardedActor,
  head,
  liveHead,
  noDocument,
  normaliseTags,
  tooLarge,
} from './artefact-head'
import { auditGuarded, refusedChange } from './audit'
import { blobText, MAX_TEXT_BYTES } from './blobs'
import { readRestoredAccess, restoredAccessSql } from './document-sharing'
import {
  externalOpeningGuard,
  openingRefusal,
  refusedOpening,
  requireExternalOpening,
  restoredRoutes,
} from './external-sharing'
import { trimLookahead } from './pagination'
import type { GroupQuery } from './provider-client'
import { type PublicationFile, readFiles, stageFiles, uploadTarget } from './publication-files'
import { redirectPrefix } from './read-path'
import { commitRevision, revisionCommitConflict } from './revision-commit'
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
export { checkPath, checkSlug } from './artefact-head'
export { listArtefacts } from './artefact-list'
export {
  type ArtefactDetails,
  canReadArtefact,
  listRevisions,
  readFile,
} from './artefact-queries'
export { deleteArtefact, renameArtefact, setArtefactTags } from './artefact-settings'
export { artefactView, getArtefact } from './artefact-view'
export {
  AccessConfirmationError,
  createShareLink,
  getShareLink,
  listShareLinks,
  revokeAllShareLinks,
  revokeShareLink,
} from './share-management'

type Publish = {
  slug: string
  title?: string
  tags?: string[]
  audience?: Audience
  files: PublicationFile[]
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
  expectedId?: string,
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
  checkPublishAccess(actor, artefact, minimum, expectedId)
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

  const { deletes, changedPaths, pending, uploaded } = readFiles(input.files, input.delete, maxBytes)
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
      // A refused batch cannot remove staged blobs, so a refused opening stops before them.
      await requireExternalOpening(db, config, actor, id, {
        localGroups: audience?.groupsJson,
        internalAccess: audience?.internalAccess,
      })
      const staged = await stageFiles(
        db,
        blobs,
        pending,
        config.maxBlobWritesPerCall,
        isContextual(actor) ? 'every' : 'new',
        isContextual(actor)
          ? { memberId: actor.id, slug: input.slug, target: uploadTarget(actor, id), uploaded }
          : undefined,
      )
      epoch = staged.epoch
      newFiles.push(...staged.newFiles)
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
      checkPublishAccess(actor, latest, minimum, expectedId)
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
  if (!artefact) {
    // A slug freed since the request arrived answers like one a hidden document holds.
    // Under contract version 2 only `contextual-creation.ts` creates a document, with its context.
    if ((expectedId !== undefined && expectedId !== noDocument) || isContextual(actor))
      throw new HiddenArtefactError()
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
  requireArtefactAccess(artefact.rank, minimum, true)
  checkArtefactId(artefact, expectedId)
}
export async function editNotes(
  runtime: Runtime,
  actor: Actor,
  input: { slug: string; notes: RevisionNotesInput | null; expectedRevision: number; message?: string },
  ctx?: ExecutionContext,
  expectedId?: string,
) {
  const db = runtime.env.DB
  const artefact = await liveHead(db, actor, input.slug, 'editor', expectedId)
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
  expectedId?: string,
) {
  checkPath(input.path)
  const { DB: db, BLOBS: blobs } = runtime.env
  const artefact = await liveHead(db, actor, input.slug, 'editor', expectedId)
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

export const deletedRetentionMs = 30 * 24 * 60 * 60 * 1_000

// Under contract version 2, each document that can be restored comes with the access this would bring back,
// read with its deletion in one statement: a page never shows the date of one and the access of another.
export async function listDeletedArtefacts(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  after = '',
  now = Date.now(),
) {
  requireMember(actor, 'admin')
  const guarded = guardedActor(actor, 'a', 3)
  const values: unknown[] = [after, now - deletedRetentionMs, ...guarded.values]
  const access = isContextual(actor) ? restoredAccessSql(actor, (value) => `?${values.push(value)}`) : 'NULL'
  const { results: artefacts } = await db
    .prepare(
      `SELECT a.id, a.slug, a.title, a.deleted_at AS deletedAt,
      p.artefact_id IS NOT NULL AS purging, p.artefact_id IS NULL AND a.deleted_at > ?2 AS restorable, `.concat(
        access,
        ` AS access
    FROM artefacts a LEFT JOIN artefact_purges p ON p.artefact_id = a.id
    WHERE a.deleted_at IS NOT NULL AND a.slug > ?1 AND `,
        guarded.admin,
        `
    UNION ALL
    SELECT p.artefact_id, p.slug, NULL, NULL, 1, 0, NULL FROM artefact_purges p
    WHERE p.slug > ?1 AND NOT EXISTS (SELECT 1 FROM artefacts WHERE id = p.artefact_id)
      AND `,
        guarded.admin,
        ' ORDER BY slug LIMIT 51',
      ),
    )
    .bind(...values)
    .all<{
      id: string
      slug: string
      title: string | null
      deletedAt: number | null
      purging: number
      restorable: number
      access: string | null
    }>()
  const last = trimLookahead(artefacts, 50)
  return {
    artefacts: artefacts.map((row) => ({
      ...row,
      purging: !!row.purging,
      restorable: !!row.restorable,
      access:
        isContextual(actor) && row.restorable && row.access ? readRestoredAccess(actor, row.access) : null,
    })),
    nextCursor: last?.slug,
  }
}

// `describer` is the operation's group query, which only contract version 2 uses here.
export async function restoreDeletedArtefact(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  slug: string,
  expectedId?: string,
  describer: Pick<GroupQuery, 'describe'> | null = null,
  // The deletion date that was shown. Contract version 2 requires it, and refuses once it is another one:
  // that later deletion may bring back other access.
  shownDeletion?: number,
) {
  requireMember(actor, 'admin')
  checkSlug(slug)
  const artefact = await head(db, slug, actor)
  if (!artefact || artefact.deletedAt === null)
    throw new ArtefactError('not_found', 'Deleted artefact not found')
  checkArtefactId(artefact, expectedId)
  if (isContextual(actor) && shownDeletion !== artefact.deletedAt)
    throw new ArtefactError('conflict', 'The artefact was restored and deleted again')
  const routes = await restoredRoutes(db, config, actor, describer, artefact.id)
  const now = Date.now()
  // After the restore and its entry, against the routes it resumes.
  const opening = externalOpeningGuard(db, config, actor, artefact.id, routes)
  const guarded = guardedActor(actor, 'a', 6)
  await db
    .batch([
      ...guarded.first,
      db
        .prepare(
          `UPDATE artefacts SET deleted_at = NULL, updated_at = MAX(?1, updated_at)
        WHERE id = ?2 AND deleted_at = ?3 AND deleted_at > ?4 AND slug = ?5 AND `.concat(
            guarded.admin,
            `
        AND NOT EXISTS (SELECT 1 FROM artefact_purges WHERE artefact_id = ?2)`,
          ),
        )
        .bind(now, artefact.id, artefact.deletedAt, now - deletedRetentionMs, slug, ...guarded.values),
      auditGuarded(db, now, actor.id, 'artefact.restore_deleted', {}, artefact.id),
      ...(opening ? [opening] : []),
    ])
    .catch(async (error: unknown) => {
      if (refusedChange(error)) throw new ArtefactError('conflict', 'The artefact is no longer restorable')
      throw refusedOpening(error) ? await openingRefusal(db, config, actor, artefact.id, routes) : error
    })
  return {}
}

export const redirectBatchLimit = 50

export async function listRedirects({ env: { DB: db } }: Runtime, actor: Actor, after = '') {
  requireMember(actor, 'admin')
  const guarded = guardedActor(actor, 'a', 2)
  const { results: redirects } = await db
    .prepare(
      `SELECT r.from_prefix AS fromPrefix,
      substr(r.from_prefix, 1, 3) || a.slug || '/' || r.target_path AS toPrefix,
      r.target_artefact_id AS targetId, r.target_path AS targetPath,
      r.created_at AS createdAt, creator.name AS creatorName
    FROM redirects r JOIN artefacts a ON a.id = r.target_artefact_id
    LEFT JOIN members creator ON creator.id = r.created_by
    WHERE r.from_prefix > ?1 AND `.concat(guarded.admin, ' ORDER BY r.from_prefix LIMIT 51'),
    )
    .bind(after, ...guarded.values)
    .all<{
      fromPrefix: string
      toPrefix: string
      targetId: string
      targetPath: string
      createdAt: number
      creatorName: string | null
    }>()
  return { redirects, nextCursor: trimLookahead(redirects, 50)?.fromPrefix }
}

type RedirectChange = { add: { fromPrefix: string; toPrefix: string }[]; remove: string[] }
// The redirects a removal saw, with null for a prefix that had none, and the artefact ID each target slug
// named, when the request arrived. A change is refused as a conflict once either was replaced.
type RedirectState = {
  redirects: { fromPrefix: string; targetId: string | null; targetPath: string | null }[]
  targets: Map<string, string>
}

// Read before the lookup. Discloses nothing: only the later decision answers.
export async function arrivalRedirects(
  db: D1Database,
  { add, remove }: RedirectChange,
): Promise<RedirectState> {
  const slugs = add.map(({ toPrefix }) => redirectPrefix(toPrefix)?.slug ?? null)
  const [redirects, targets] = await db.batch([
    db
      .prepare(`SELECT p.value AS fromPrefix, r.target_artefact_id AS targetId, r.target_path AS targetPath
        FROM json_each(?) p LEFT JOIN redirects r ON r.from_prefix = p.value`)
      .bind(JSON.stringify([...remove, ...add.map(({ fromPrefix }) => fromPrefix)])),
    db
      .prepare('SELECT slug, id FROM artefacts WHERE slug IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(slugs)),
  ])
  return {
    redirects: redirects.results as RedirectState['redirects'],
    targets: new Map((targets.results as { slug: string; id: string }[]).map(({ slug, id }) => [slug, id])),
  }
}

export async function setRedirects(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  { add, remove }: RedirectChange,
  expected?: RedirectState,
) {
  requireMember(actor, 'admin')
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
    const target = expected ? (expected.targets.get(to.slug) ?? 'none') : null
    return [fromPrefix, from.slug, to.slug, toPrefix.slice(to.slug.length + 4), target]
  })
  if (remove.some((prefix) => !redirectPrefix(prefix)))
    throw new ArtefactError('invalid_input', 'Invalid redirect prefix')
  const now = Date.now()
  const guarded = guardedActor(actor, 'a', 6)
  const changed = () => new ArtefactError('conflict', 'A redirect or its target has changed')
  try {
    await db.batch([
      ...guarded.first,
      // Without administration, or when a redirect to remove or overwrite was replaced, the entry has no detail and
      // aborts the whole batch before any change (`refusedChange`).
      db
        .prepare(
          `INSERT INTO audit_log (id, at, member_id, action, detail_json)
          VALUES (?1, ?2, ?3, 'redirects.set', CASE WHEN `.concat(
            guarded.admin,
            ` AND NOT EXISTS (SELECT 1 FROM json_each(?5) p
              JOIN redirects r ON r.from_prefix = json_extract(p.value, '$.fromPrefix')
              WHERE r.target_artefact_id IS NOT json_extract(p.value, '$.targetId')
                OR r.target_path IS NOT json_extract(p.value, '$.targetPath')) THEN ?4 END)`,
          ),
        )
        .bind(
          crypto.randomUUID(),
          now,
          actor.id,
          JSON.stringify({ add, remove }),
          JSON.stringify(expected?.redirects ?? []),
          ...guarded.values,
        ),
      db
        .prepare('DELETE FROM redirects WHERE from_prefix IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(remove)),
      db
        .prepare(
          `INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
          SELECT json_extract(p.value, '$[0]'), json_extract(p.value, '$[1]'),
            (SELECT id FROM artefacts WHERE slug = json_extract(p.value, '$[2]') AND deleted_at IS NULL
              AND id = COALESCE(json_extract(p.value, '$[4]'), id)),
            json_extract(p.value, '$[3]'), ?1, ?2 FROM json_each(?3) p WHERE true
          ON CONFLICT(from_prefix) DO UPDATE SET target_artefact_id = excluded.target_artefact_id,
            target_path = excluded.target_path, created_at = excluded.created_at, created_by = excluded.created_by`,
        )
        .bind(now, actor.id, JSON.stringify(additions)),
    ])
    return {}
  } catch (error) {
    if (/NOT NULL constraint failed: redirects\.target_artefact_id\b/.test(diagnostic(error))) {
      const { targets } = await arrivalRedirects(db, { add, remove: [] })
      if (expected && [...targets].some(([slug, id]) => expected.targets.get(slug) !== id)) throw changed()
      throw new ArtefactError('not_found', 'Redirect target must be a live artefact')
    }
    if (!refusedChange(error)) throw error
  }
  const current = guardedActor(actor, 'a', 1)
  const admin = await db
    .prepare('SELECT 1 WHERE '.concat(current.admin))
    .bind(...current.values)
    .first()
  if (!admin) throw new ArtefactError('forbidden', 'An active admin is required')
  throw changed()
}
