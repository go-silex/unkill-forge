import type { Runtime } from '../config'
import type { ContextFacts } from './actor-confirmation'
import { type ContextualProjection, inheritsRank } from './actor-projection'
import { type ArtefactAccess, type InternalAccess, shownInternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { prepareAudience } from './artefact-grants'
import { checkSlug, conflict, diagnostic, normaliseTags, tooLarge, type Visibility } from './artefact-head'
import { refuseInternalLevel, requireIdentifiedPower, requirePower } from './contextual-opening'
import {
  type ContextBinding,
  type ContextChoice,
  ContextRefusal,
  checkOwnedContext,
  creationContext,
} from './creation-context'
import { planInitialGrants } from './delegated-audience-plan'
import { checkDelegatedGrantWrite, checkRequestedGrants } from './delegated-grants'
import { describeByReference } from './group-query'
import type { ContextualOperation } from './operation'
import {
  type PublicationFile,
  type Receipt,
  readFiles,
  receiptChunks,
  receiptSql,
  stageFiles,
  uploadNotFound,
} from './publication-files'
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

// Creation under a contextual version (docs/proposals/contextual-authority-v2 §6.1): preparing the uploads
// of a new document, and publishing its first revision. Both only create: a document that holds the slug
// stays as it is. Its effective owner, who knows it, learns that its context cannot change; anyone else
// gets the same answer whether or not they may see it.

type RequestedGrant = { reference: string; access: ArtefactAccess }
export type InitialAudience = {
  // Contract version 2 only; version 3 refuses it.
  internalAccess?: InternalAccess
  visibility?: Visibility
  groups?: RequestedGrant[]
}
export type NewDocument = {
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
const takenSql = `SELECT id FROM artefacts WHERE slug = ?1
  UNION ALL SELECT NULL FROM reserved_lifecycle_slugs WHERE slug = ?1`

// Whether the slug is taken, to answer only once the actor may create. The effective owner of the document
// that holds it is answered here, in that document's context.
async function slugHeld(
  db: D1Database,
  operation: ContextBinding,
  slug: string,
  named: ContextChoice | undefined,
): Promise<boolean> {
  const holder = await db.prepare(takenSql).bind(slug).first<{ id: string | null }>()
  if (holder?.id && (await checkOwnedContext(db, operation, holder.id, named))) throw slugTaken()
  return holder !== null
}

export async function prepareCreation(
  { env: { DB: db }, config }: Runtime,
  operation: ContextBinding,
  { slug, context, files }: { slug: string; context?: ContextChoice; files: UploadRequest[] },
  arrivedHeld = false,
) {
  const { actor, bindContext } = operation
  checkSlug(slug)
  const held = (await slugHeld(db, operation, slug, context)) || arrivedHeld
  const facts = creationContext(actor, context)
  const { ref } = facts
  bindContext(ref)
  requireInherited(actor, facts)
  if (files.length === 0) throw new ArtefactError('invalid_input', 'Name at least one file to upload')
  checkUploadFiles(config, files)
  if (held) throw slugTaken()
  const now = Date.now()
  // Every file is sent: saying that Forge already holds one needs read access to a document that has it.
  const { receipts, rows } = await uploadRows(config, files, now)
  const statements = [actor.delegated.ensure]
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

// The context the named uploads were prepared in, or `undefined` without uploads. One that is not this
// person's, for this slug and path, or that no contextual creation prepared, is not found. Whether each can
// still be published is decided by `stageFiles` before it stores anything, and by the batch.
async function preparedContext(
  db: D1Database,
  actor: ContextualProjection,
  slug: string,
  uploaded: Receipt[],
): Promise<string | undefined> {
  if (uploaded.length === 0) return undefined
  const found = await db.batch<{ ref: string | null }>(
    receiptChunks(uploaded).map((chunk) =>
      db
        .prepare(`SELECT DISTINCT u.context_ref AS ref FROM json_each(?1) AS entry
          LEFT JOIN uploads AS u ON ${receiptSql}`)
        .bind(chunk, slug, actor.id),
    ),
  )
  const refs = new Set(found.flatMap(({ results }) => results.map(({ ref }) => ref)))
  if (refs.has(null)) throw uploadNotFound()
  if (refs.size > 1) throw new ContextRefusal('context_not_single')
  return [...refs][0] ?? undefined
}

// With inherited ranks a new document is always open to its context, even when its author inherits none.
function requireInherited(actor: ContextualProjection, facts: ContextFacts) {
  if (inheritsRank(actor)) requirePower(facts, 'internal')
}

// §6.3 against an empty document. A field that is not named keeps the default: private, and internal
// Editor only for someone who both receives this context's internal audience and may open it. Under contract
// version 3 the document stores no level: it always keeps `none`. Groups are decided afterwards, on their
// description.
function initialAudience(
  actor: ContextualProjection,
  facts: ContextFacts,
  requested: Omit<InitialAudience, 'groups'>,
) {
  refuseInternalLevel(actor, requested)
  requireInherited(actor, facts)
  const { internalAccess, visibility } = prepareAudience(requested)
  const receives = 'receive_internal' in facts && facts.receive_internal
  const byDefault = receives && facts.target_internal ? 'editor' : 'none'
  const audience = {
    internalAccess: internalAccess ?? byDefault,
    visibility: visibility ?? 'private',
  } as const
  if (audience.internalAccess !== 'none') requirePower(facts, 'internal')
  if (audience.visibility === 'public') requirePower(facts, 'anonymous')
  return audience
}

// The context a choice settles and the audience a document created there would start with, for a person
// preparing a creation. It writes nothing, and the creation decides again on its own facts.
export function previewCreation({ actor, bindContext }: ContextBinding, context?: ContextChoice) {
  const facts = creationContext(actor, context)
  bindContext(facts.ref)
  const { internalAccess, visibility } = initialAudience(actor, facts, {})
  const shown = { internalAccess: shownInternalAccess(actor, internalAccess), visibility }
  return { ref: facts.ref, kind: facts.kind, audience: shown }
}

// The explicit groups, on their one description in the bound context. Every visible external group needs the
// power to open to it before the eligibility of any; a hidden one is only ever refused as not eligible.
async function initialGrants(
  query: ContextualOperation['groups'],
  facts: ContextFacts,
  requested: RequestedGrant[],
): Promise<string> {
  const described = await describeByReference(
    query,
    requested.map(({ reference }) => reference),
  )
  requireIdentifiedPower(facts, described.values())
  return planInitialGrants(requested, described)
}

export async function createArtefact(
  runtime: Runtime,
  operation: ContextBinding & Pick<ContextualOperation, 'groups'>,
  input: NewDocument,
  ctx?: ExecutionContext,
  // The slug named a document when the request arrived: it creates none, even once that slug is free.
  arrivedHeld = false,
) {
  const {
    env: { DB: db, BLOBS: blobs },
    config,
  } = runtime
  const { actor, bindContext } = operation
  const { slug } = input
  checkSlug(slug)
  const held = (await slugHeld(db, operation, slug, input.context)) || arrivedHeld
  if (input.files.length > config.maxFilesPerArtefact)
    throw tooLarge('File count', config.maxFilesPerArtefact)
  if (input.files.length === 0)
    throw new ArtefactError('invalid_input', 'The revision must contain at least one file')
  const { pending, uploaded } = readFiles(input.files, undefined, config.maxInlineBytes)
  // What the preparation settled is checked again and never replaced, even by a sole remaining unit.
  const prepared = await preparedContext(db, actor, slug, uploaded)
  if (prepared !== undefined) {
    bindContext(prepared)
    if (input.context !== undefined && input.context !== prepared)
      throw new ContextRefusal('context_not_single')
  }
  const facts = creationContext(actor, input.context, prepared)
  const { ref } = facts
  bindContext(ref)
  const { groups: requested = [], ...opening } = input.audience ?? {}
  const { internalAccess, visibility } = initialAudience(actor, facts, opening)
  checkRequestedGrants(requested)
  const tags = input.tags === undefined ? undefined : normaliseTags(input.tags)
  const notes = input.notes === undefined ? undefined : normaliseNotes(input.notes)
  if (held) throw slugTaken()
  const grants = await initialGrants(operation.groups, facts, requested)
  const staged = pending.length
    ? await stageFiles(db, blobs, pending, config.maxBlobWritesPerCall, 'every', {
        memberId: actor.id,
        slug,
        target: { context: ref },
        uploaded,
      })
    : { epoch: undefined, newFiles: [] }
  const {
    id,
    delegated: { ensure, instance },
  } = actor
  try {
    const { url, revision } = await commitRevision(
      runtime,
      { id, ensure, instance, context: ref, visibility, internalAccess, grants },
      {
        id: crypto.randomUUID(),
        slug,
        current: 0,
        title: input.title,
        tags,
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
    const shown = shownInternalAccess(actor, internalAccess)
    return {
      url,
      revision,
      context: ref,
      audience: { ...(shown && { internalAccess: shown }), visibility, groups: requested },
    }
  } catch (error) {
    checkDelegatedGrantWrite(error)
    if (/NOT NULL constraint failed: files\.sha256\b/.test(diagnostic(error))) throw uploadNotFound()
    if (/(?:UNIQUE|NOT NULL) constraint failed: artefacts\.slug\b/.test(diagnostic(error))) throw slugTaken()
    if (revisionCommitConflict(error)) throw conflict(0)
    throw error
  }
}
