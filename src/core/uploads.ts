import type { Config, Runtime } from '../config'
import { type DelegatedProjection, isDelegated } from './actor-projection'
import { accessRankSql, activeInternalSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkPath, checkSlug } from './artefacts'
import { contentType } from './blobs'
import { hashSecret, type Member, randomSecret } from './index'
import { takesUploadsSql } from './publication-files'

const putLifetime = 15 * 60_000
export const publishLifetime = 60 * 60_000

export const issuer = "m.status = 'active' AND m.affiliation = 'internal'"
const liveSlugRank = [
  '(SELECT',
  accessRankSql('a', 'm.id'),
  'FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL)',
].join(' ')
// A delegated issue that inserts nothing aborts its batch, so `ensure` leaves no reference behind.
export const refusedIssue = 'forge_upload_refused'
// Keep the hash index probe ahead of the live artefact and audience checks.
const retainedSource = (actor: string, retention: string, facts?: string) =>
  [
    'AND a.deleted_at IS NULL AND f.revision > a.current_revision -',
    retention,
    'AND',
    accessRankSql('a', actor, facts),
    '>= 1',
  ].join(' ')
const readableSource = [
  'SELECT j.value AS sha256, (SELECT f.size FROM files f JOIN artefacts a ON a.id = f.artefact_id',
  'WHERE f.sha256 = j.value',
  retainedSource('?2', '?3'),
  'LIMIT 1) AS size FROM json_each(?1) j',
].join(' ')
const issueUploads = [
  `INSERT INTO uploads (token_hash, upload_id, member_id, slug, path, sha256, size,
    content_type, state, expires_at, created_at, member_generation)
  SELECT j.value ->> 0, j.value ->> 1, m.id, ?1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
    j.value ->> 5, CASE WHEN j.value ->> 6 = 'stored' AND NOT EXISTS (
      SELECT 1 FROM files f JOIN artefacts a ON a.id = f.artefact_id
      WHERE f.sha256 = (j.value ->> 3) AND f.size = (j.value ->> 4)`,
  retainedSource('?4', '?6'),
  `) THEN NULL ELSE j.value ->> 6 END, j.value ->> 7, ?2, m.generation
  FROM members m CROSS JOIN json_each(?3) j WHERE m.id = ?4 AND m.generation = ?5 AND`,
  issuer,
  'AND COALESCE(',
  liveSlugRank,
  ', 2) >= 2',
].join(' ')
const delegatedReadable = [
  'SELECT j.value AS sha256, (SELECT f.size FROM files f JOIN artefacts a ON a.id = f.artefact_id',
  'WHERE f.sha256 = j.value',
  retainedSource('?2', '?3', '?4'),
  'LIMIT 1) AS size FROM json_each(?1) j',
].join(' ')
// The rank for a slug without a live document: an internal actor may create there, except under contract
// version 2, whose creations prepare their uploads with a context (`contextual-creation.ts`).
const absentRank = (facts: string) => `CASE WHEN json_type(${facts}, '$.owns') IS NULL THEN 2 ELSE 0 END`
const issueDelegated = [
  'INSERT INTO uploads (token_hash, upload_id, member_id, slug, path, sha256, size,',
  'content_type, state, expires_at, created_at, member_generation, context_ref)',
  'SELECT j.value ->> 0, j.value ->> 1, m.id, ?1, j.value ->> 2, j.value ->> 3, j.value ->> 4,',
  "j.value ->> 5, CASE WHEN j.value ->> 6 = 'stored' AND NOT EXISTS (",
  'SELECT 1 FROM files f JOIN artefacts a ON a.id = f.artefact_id',
  'WHERE f.sha256 = (j.value ->> 3) AND f.size = (j.value ->> 4)',
  retainedSource('?4', '?6', '?5'),
  ') THEN NULL ELSE j.value ->> 6 END, j.value ->> 7, ?2, m.generation, ?7',
  "FROM members m CROSS JOIN json_each(?3) j WHERE m.id = ?4 AND m.kind = 'delegated' AND",
  activeInternalSql('?4', '?5'),
  'AND COALESCE((SELECT',
  accessRankSql('a', '?4', '?5'),
  'FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL),',
  absentRank('?5'),
  ') >= 2 AND (?8 IS NULL OR',
  takesUploadsSql({ id: '?8', slug: '?1', instance: '?9', context: '?7' }),
  ')',
].join(' ')

type UploadIssuer = DelegatedProjection | (Member & { generation: number })

async function checkIssuer(db: D1Database, actor: UploadIssuer, slug: string) {
  const rank = isDelegated(actor)
    ? await db
        .prepare(
          [
            'SELECT COALESCE((SELECT',
            accessRankSql('a', '?2', '?3'),
            'FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL),',
            absentRank('?3'),
            ') AS rank WHERE',
            activeInternalSql('?2', '?3'),
          ].join(' '),
        )
        .bind(slug, actor.id, actor.delegated.facts)
        .first<number>('rank')
    : await db
        .prepare(
          [
            'SELECT COALESCE(',
            liveSlugRank,
            ', 2) AS rank FROM members m WHERE m.id = ?2',
            'AND m.generation = ?3 AND',
            issuer,
          ].join(' '),
        )
        .bind(slug, actor.id, actor.generation)
        .first<number>('rank')
  if (rank === null) throw new ArtefactError('forbidden', 'An active internal member is required')
  requireArtefactAccess(rank, 'editor', true)
}

export type UploadRequest = { path: string; size: number; sha256: string; contentType?: string }
type UploadReceipt = { path: string; uploadId: string } & ({ url: string } | { alreadyStored: true })

export function checkUploadCount(args: { files?: unknown }, limit: number) {
  if (Array.isArray(args.files) && args.files.length > limit) {
    throw new ArtefactError('too_large', `Upload count exceeds the configured limit of ${limit}`)
  }
}

// The distinct hashes of the files an upload request names, once checked.
export function checkUploadFiles(config: Config, files: UploadRequest[]) {
  checkUploadCount({ files }, config.maxBlobWritesPerCall)
  const paths = new Set<string>()
  const hashes = new Set<string>()
  for (const file of files) {
    checkPath(file.path)
    if (paths.has(file.path)) throw new ArtefactError('invalid_input', 'Upload paths must be unique')
    if (file.size > config.maxUploadBytes) {
      throw new ArtefactError(
        'too_large',
        `Upload size exceeds the configured limit of ${config.maxUploadBytes}`,
      )
    }
    paths.add(file.path)
    hashes.add(file.sha256)
  }
  return hashes
}

// The receipts for the caller and the rows to insert; only the hash of each token is stored.
export async function uploadRows(
  config: Config,
  files: UploadRequest[],
  now: number,
  referenced: ReadonlyMap<string, number> = new Map(),
) {
  const receipts: UploadReceipt[] = []
  const rows = await Promise.all(
    files.map(async (file) => {
      const token = randomSecret()
      const uploadId = crypto.randomUUID()
      const alreadyStored = referenced.has(file.sha256)
      receipts.push(
        alreadyStored
          ? { path: file.path, uploadId, alreadyStored }
          : { path: file.path, uploadId, url: `${config.manageOrigin}/upload/${token}` },
      )
      return [
        await hashSecret(token),
        uploadId,
        file.path,
        file.sha256,
        file.size,
        file.contentType ?? contentType(file.path),
        alreadyStored ? 'stored' : 'pending',
        now + (alreadyStored ? publishLifetime : putLifetime),
        crypto.randomUUID(),
      ]
    }),
  )
  return { receipts, rows }
}

// Right after an insert that may issue nothing: aborts the batch.
export function refuseEmptyIssue(db: D1Database) {
  return db.prepare("SELECT CASE WHEN changes() = 0 THEN json_extract('{}', '".concat(refusedIssue, "') END"))
}

export function auditIssue(
  db: D1Database,
  { now, actorId, slug, chunk }: { now: number; actorId: string; slug: string; chunk: string },
) {
  return db
    .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT value ->> 8, ?1, ?2, 'upload.issue',
          json_object('slug', ?3, 'path', value ->> 2, 'sha256', value ->> 3, 'size', value ->> 4)
        FROM json_each(?4) WHERE changes() > 0`)
    .bind(now, actorId, slug, chunk)
}

export async function createUploads(
  { env: { DB: db }, config }: Runtime,
  issuer: UploadIssuer,
  { slug, files }: { slug: string; files: UploadRequest[] },
  // Under contract version 2, the document to revise and its stored context, chosen on arrival.
  target?: { id: string; context: string | null },
) {
  requireMember(issuer, 'internal')
  checkSlug(slug)
  const hashes = checkUploadFiles(config, files)
  await checkIssuer(db, issuer, slug)
  const referenced = new Map<string, number>()
  const digests = [...hashes]
  const facts = isDelegated(issuer) ? issuer.delegated.facts : undefined
  for (let start = 0; start < digests.length; start += 256) {
    const { results } = await db
      .prepare(facts === undefined ? readableSource : delegatedReadable)
      .bind(
        JSON.stringify(digests.slice(start, start + 256)),
        issuer.id,
        config.revisionRetention,
        ...(facts === undefined ? [] : [facts]),
      )
      .all<{ sha256: string; size: number | null }>()
    for (const { sha256, size } of results) if (size !== null) referenced.set(sha256, size)
  }
  for (const file of files) {
    const size = referenced.get(file.sha256)
    if (size !== undefined && size !== file.size)
      throw new ArtefactError('invalid_input', 'Size does not match the referenced blob')
  }

  const now = Date.now()
  const { receipts, rows } = await uploadRows(config, files, now, referenced)
  const statements = []
  if (isDelegated(issuer) && rows.length > 0) statements.push(issuer.delegated.ensure)
  for (let start = 0; start < rows.length; start += 24) {
    const chunk = JSON.stringify(rows.slice(start, start + 24))
    statements.push(
      isDelegated(issuer)
        ? db
            .prepare(issueDelegated)
            .bind(
              slug,
              now,
              chunk,
              issuer.id,
              issuer.delegated.facts,
              config.revisionRetention,
              target?.context ?? null,
              target?.id ?? null,
              issuer.delegated.instance,
            )
        : db
            .prepare(issueUploads)
            .bind(slug, now, chunk, issuer.id, issuer.generation, config.revisionRetention),
    )
    if (isDelegated(issuer)) statements.push(refuseEmptyIssue(db))
    statements.push(auditIssue(db, { now, actorId: issuer.id, slug, chunk }))
  }
  if (statements.length === 0) return { files: receipts }
  try {
    const issued = await db.batch(statements)
    const uploaded = issued[isDelegated(issuer) ? 1 : 0]
    if (!uploaded.meta.changes) {
      await checkIssuer(db, issuer, slug)
      throw new ArtefactError('conflict', 'The slug is unavailable')
    }
    return { files: receipts }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    const message = `${error.message} ${error.cause}`
    if (/NOT NULL constraint failed: uploads\.state\b|forge blob purge in progress/.test(message))
      throw new ArtefactError('conflict', 'Blob references changed; request new uploads')
    if (!message.includes(refusedIssue)) throw error
    await checkIssuer(db, issuer, slug)
    throw new ArtefactError(
      'conflict',
      target
        ? 'This artefact changed or belongs to another installation. Read it again or publish its files inline.'
        : 'The slug is unavailable',
    )
  }
}
