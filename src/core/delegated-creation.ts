import type { Runtime } from '../config'
import type { ContextFacts } from './actor-confirmation'
import type { DelegatedProjection } from './actor-projection'
import type { ArtefactAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { prepareAudience } from './artefact-grants'
import { checkSlug, conflict, diagnostic, normaliseTags, tooLarge, type Visibility } from './artefact-head'
import { refuseInternalLevel, requireIdentifiedPower, requirePower } from './context-powers'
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
import type { DelegatedOperation } from './operation'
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

// Delegated creation: preparing the uploads
// of a new document, and publishing its first revision. Both only create: a document that holds the slug
// stays as it is. Its effective owner, who knows it, learns that its context cannot change; anyone else
// gets the same answer whether or not they may see it.

type RequestedGrant = { reference: string; access: ArtefactAccess }
type InitialAudience = {
  // Always refused: collective access is each person's own rank in the context.
  internalAccess?: unknown
  // Whether the ranks people hold in the context apply to the document. They do unless it is `false`.
  inheritsAccess?: boolean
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

export type UploadPreparation = {
  slug: string
  context?: ContextChoice
  files: UploadRequest[]
  // The choice the document will be created with. Nothing stores it: the publication decides on its own.
  inheritsAccess?: boolean
}

export async function prepareCreation(
  { env: { DB: db }, config }: Runtime,
  operation: ContextBinding,
  { slug, context, files, inheritsAccess = true }: UploadPreparation,
  arrivedHeld = false,
) {
  const { actor, bindContext } = operation
  checkSlug(slug)
  const held = (await slugHeld(db, operation, slug, context)) || arrivedHeld
  const facts = creationContext(actor, context)
  const { ref } = facts
  bindContext(ref)
  if (inheritsAccess) requirePower(facts, 'internal')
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
// person's, for this slug and path, or that no creation prepared, is not found. Whether each can
// still be published is decided by `stageFiles` before it stores anything, and by the batch.
async function preparedContext(
  db: D1Database,
  actor: DelegatedProjection,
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

// What a new document starts with beside its groups: private and open to its context unless named, even when
// its author inherits no rank there. Groups are decided afterwards, on their description.
function initialRoutes(facts: ContextFacts, requested: Omit<InitialAudience, 'groups'>) {
  refuseInternalLevel(requested)
  const { inheritsAccess = true } = requested
  if (inheritsAccess) requirePower(facts, 'internal')
  const visibility = prepareAudience({ visibility: requested.visibility }).visibility ?? 'private'
  if (visibility === 'public') requirePower(facts, 'anonymous')
  return { visibility, inheritsAccess }
}

// The context a choice settles, once a document could be created there with the default audience, for a
// person preparing a creation. It writes nothing, and the creation decides again on its own facts.
export function previewCreation({ actor, bindContext }: ContextBinding, context?: ContextChoice) {
  const facts = creationContext(actor, context)
  bindContext(facts.ref)
  initialRoutes(facts, {})
  return { ref: facts.ref, kind: facts.kind }
}

// The explicit groups, on their one description in the bound context. Every visible external group needs the
// power to open to it before the eligibility of any; a hidden one is only ever refused as not eligible.
async function initialGrants(
  query: DelegatedOperation['groups'],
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
  operation: ContextBinding & Pick<DelegatedOperation, 'groups'>,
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
  const routes = initialRoutes(facts, opening)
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
      { id, ensure, instance, context: ref, ...routes, grants },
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
    return {
      url,
      revision,
      context: ref,
      audience: { ...routes, groups: requested },
    }
  } catch (error) {
    checkDelegatedGrantWrite(error)
    if (/NOT NULL constraint failed: files\.sha256\b/.test(diagnostic(error))) throw uploadNotFound()
    if (/(?:UNIQUE|NOT NULL) constraint failed: artefacts\.slug\b/.test(diagnostic(error))) throw slugTaken()
    if (revisionCommitConflict(error)) throw conflict(0)
    throw error
  }
}
