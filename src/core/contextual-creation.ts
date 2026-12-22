import type { Runtime } from '../config'
import type { ContextFacts } from './actor-confirmation'
import { type ContextualProjection, contextFacts } from './actor-projection'
import type { InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { prepareAudience } from './artefact-grants'
import { checkSlug, conflict, diagnostic, normaliseTags, tooLarge, type Visibility } from './artefact-head'
import { type ContextChoice, ContextRefusal, creationContext, requireStoredContext } from './creation-context'
import { type PublicationFile, readFiles, stageFiles } from './publication-files'
import { commitRevision, revisionCommitConflict } from './revision-commit'
import { normaliseNotes, type RevisionNotesInput } from './revision-notes'
import {
  auditIssue,
  checkUploadFiles,
  refusedIssue,
  refuseEmptyIssue,
  type UploadRequest,
  uploadRows,
} from './uploads'

// Creation under contract version 2 (docs/proposals/contextual-authority-v2 §6.1): preparing the uploads
// of a new document, and publishing its first revision. Both only create: a document that holds the slug
// stays as it is. Its effective owner, who knows it, learns that its context cannot change; anyone else
// gets the same answer whether or not they may see it.

// What the operation gives (`runContextualOperation`). `bindContext` records its settled context for the
// audit; it checks no power.
export type CreationOperation = { actor: ContextualProjection; bindContext: (ref: string) => void }

export type InitialAudience = { internalAccess?: InternalAccess; visibility?: Visibility }
type NewDocument = {
  slug: string
  // Needed when no sole unit can be chosen; may repeat what the preparation settled, never replace it.
  context?: ContextChoice
  title?: string
  tags?: string[]
  audience?: InitialAudience
  files: PublicationFile[]
  message?: string
  notes?: RevisionNotesInput | null
}

const slugTaken = () => new ArtefactError('conflict', 'The slug is unavailable')
const takenSql = `SELECT 1 FROM artefacts WHERE slug = ?1
  UNION ALL SELECT 1 FROM reserved_lifecycle_slugs WHERE slug = ?1`

// Whether the slug is taken, to answer only once the actor may create. The effective owner of the live
// document that holds it is refused here, in that document's context: the recorded owner, internal and
// attached to it (§6.2). This grants nothing, so it stands in for no other rank.
async function slugHeld(
  db: D1Database,
  { actor, bindContext }: CreationOperation,
  slug: string,
  named: ContextChoice | undefined,
): Promise<boolean> {
  const owned = await db
    .prepare(`SELECT context_ref AS ref FROM artefacts
      WHERE slug = ? AND owner_id = ? AND context_instance = ? AND deleted_at IS NULL`)
    .bind(slug, actor.id, actor.instance)
    .first<string>('ref')
  if (owned !== null && actor.affiliation === 'internal' && contextFacts(actor, owned)) {
    bindContext(owned)
    requireStoredContext(owned, named)
    throw slugTaken()
  }
  return (await db.prepare(takenSql.concat(' LIMIT 1')).bind(slug).first()) !== null
}

export async function prepareCreation(
  { env: { DB: db }, config }: Runtime,
  operation: CreationOperation,
  { slug, context, files }: { slug: string; context?: ContextChoice; files: UploadRequest[] },
) {
  const { actor, bindContext } = operation
  checkSlug(slug)
  const held = await slugHeld(db, operation, slug, context)
  const { ref } = creationContext(actor, context)
  bindContext(ref)
  if (files.length === 0) throw new ArtefactError('invalid_input', 'Name at least one file to upload')
  checkUploadFiles(config, files)
  if (held) throw slugTaken()
  const now = Date.now()
  // Every file is sent: saying that Forge already holds one needs read access to a document that has it.
  const { receipts, rows } = await uploadRows(config, files, now)
  const statements = [actor.ensure]
  for (let start = 0; start < rows.length; start += 24) {
    const chunk = JSON.stringify(rows.slice(start, start + 24))
    statements.push(
      db
        .prepare(
          `INSERT INTO uploads (token_hash, upload_id, member_id, slug, path, sha256, size,
            content_type, state, expires_at, created_at, member_generation, context_ref)
          SELECT j.value ->> 0, j.value ->> 1, m.id, ?1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
            j.value ->> 5, j.value ->> 6, j.value ->> 7, ?2, m.generation, ?5
          FROM members m CROSS JOIN json_each(?3) j WHERE m.id = ?4 AND m.kind = 'delegated'
            AND NOT EXISTS (`.concat(takenSql, ')'),
        )
        .bind(slug, now, chunk, actor.id, ref),
      refuseEmptyIssue(db),
      auditIssue(db, { now, actorId: actor.id, slug, chunk }),
    )
  }
  await db.batch(statements).catch((error: unknown) => {
    throw diagnostic(error).includes(refusedIssue) ? slugTaken() : error
  })
  return { context: ref, files: receipts }
}

// The context the named uploads were prepared in, or `undefined` without uploads. An upload that is not
// this person's for this slug, is not stored, or was not prepared by a contextual creation is not found.
async function preparedContext(
  db: D1Database,
  actor: ContextualProjection,
  slug: string,
  uploaded: { uploadId: string }[],
): Promise<string | undefined> {
  if (uploaded.length === 0) return undefined
  const { results } = await db
    .prepare(`SELECT DISTINCT u.context_ref AS ref FROM json_each(?1) j LEFT JOIN uploads u
      ON u.upload_id = j.value AND u.member_id = ?2 AND u.slug = ?3 AND u.state = 'stored'`)
    .bind(JSON.stringify(uploaded.map(({ uploadId }) => uploadId)), actor.id, slug)
    .all<{ ref: string | null }>()
  const refs = results.map(({ ref }) => {
    if (ref === null) throw uploadNotFound()
    return ref
  })
  if (refs.length > 1) throw new ContextRefusal('context_not_single')
  return refs[0]
}

const uploadNotFound = () => new ArtefactError('not_found', 'Stored upload not found for this file')

// §6.3 against an empty document. A field that is not named keeps the default: private, and internal
// Editor only for someone who both receives this context's internal audience and may open it.
function initialAudience(facts: ContextFacts, requested: InitialAudience = {}) {
  const { internalAccess, visibility } = prepareAudience(requested)
  const byDefault = facts.receive_internal && facts.target_internal ? 'editor' : 'none'
  const audience = {
    internalAccess: internalAccess ?? byDefault,
    visibility: visibility ?? 'private',
  } as const
  if (audience.internalAccess !== 'none' && !facts.target_internal) throw new ContextRefusal('power_missing')
  if (audience.visibility === 'public' && !facts.open_anonymous) throw new ContextRefusal('power_missing')
  return audience
}

export async function createArtefact(
  runtime: Runtime,
  operation: CreationOperation,
  input: NewDocument,
  ctx?: ExecutionContext,
) {
  const {
    env: { DB: db, BLOBS: blobs },
    config,
  } = runtime
  const { actor, bindContext } = operation
  const { slug } = input
  checkSlug(slug)
  const held = await slugHeld(db, operation, slug, input.context)
  if (input.files.length > config.maxFilesPerArtefact)
    throw tooLarge('File count', config.maxFilesPerArtefact)
  if (input.files.length === 0)
    throw new ArtefactError('invalid_input', 'The revision must contain at least one file')
  const { pending, uploaded } = readFiles(input.files, undefined, config.maxInlineBytes)
  // What the preparation settled is checked again and never replaced, even by a sole remaining unit.
  const prepared = await preparedContext(db, actor, slug, uploaded)
  if (prepared !== undefined) bindContext(prepared)
  const facts = creationContext(
    actor,
    prepared === undefined || input.context === undefined
      ? (prepared ?? input.context)
      : [prepared, input.context].flat(),
  )
  const { ref } = facts
  bindContext(ref)
  const { internalAccess, visibility } = initialAudience(facts, input.audience)
  const tags = input.tags === undefined ? undefined : normaliseTags(input.tags)
  const notes = input.notes === undefined ? undefined : normaliseNotes(input.notes)
  if (held) throw slugTaken()
  const staged = pending.length
    ? await stageFiles(db, blobs, pending, config.maxBlobWritesPerCall)
    : { epoch: undefined, newFiles: [] }
  const { id, ensure, instance } = actor
  try {
    const { url, revision } = await commitRevision(
      runtime,
      { id, ensure, instance, context: ref, visibility },
      {
        id: crypto.randomUUID(),
        slug,
        current: 0,
        title: input.title,
        tags,
        audience: { internalAccess, groupsJson: null, visibility },
        message: input.message,
        action: 'artefact.publish',
        mode: 'replace',
        carry: [],
        ...staged,
        uploaded,
        notes,
      },
      ctx,
    )
    return { url, revision, context: ref, audience: { internalAccess, visibility } }
  } catch (error) {
    if (/NOT NULL constraint failed: files\.sha256\b/.test(diagnostic(error))) throw uploadNotFound()
    if (/(?:UNIQUE|NOT NULL) constraint failed: artefacts\.slug\b/.test(diagnostic(error))) throw slugTaken()
    if (revisionCommitConflict(error)) throw conflict(0)
    throw error
  }
}
