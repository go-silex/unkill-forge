import type { Runtime } from '../config'
import { auditChange, hashSecret } from './index'
import { storeUpload } from './upload-storage'
import { issuer, publishLifetime } from './uploads'

const receivingLifetime = 60 * 60_000

// A capability stores bytes only in the mode that issued it: standalone for an active internal
// local member of the same generation, delegated for an attribution reference of this instance
// (bound at `instance`). Neither mode accepts the other's issuer.
function validPutIssuer(instance?: string) {
  return [
    'EXISTS (SELECT 1 FROM members m WHERE m.id = uploads.member_id',
    'AND m.generation = uploads.member_generation AND',
    instance === undefined ? issuer : "m.kind = 'delegated' AND m.delegated_instance = ".concat(instance),
    ')',
  ].join(' ')
}

type ClaimedUpload = {
  uploadId: string
  memberId: string
  slug: string
  path: string
  size: number
  sha256: string
  epoch: number
}

export async function receiveUpload(
  runtime: Runtime,
  token: string,
  length: string | null,
  body: ReadableStream | null,
) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return 404
  const { DB: db, BLOBS: bucket } = runtime.env
  const { authority } = runtime.config
  const instance = authority.mode === 'delegated' ? [authority.instance] : []
  const hash = await hashSecret(token)
  const claimedAt = Date.now()
  const upload = await db
    .prepare(
      [
        `UPDATE uploads SET state = 'receiving', expires_at = ?1
      WHERE token_hash = ?2 AND state = 'pending' AND expires_at > ?3 AND`,
        validPutIssuer(instance.length ? '?4' : undefined),
        `RETURNING upload_id AS uploadId, member_id AS memberId, slug, path, size, sha256,
        (SELECT epoch FROM blob_purge_epoch WHERE singleton = 1) AS epoch`,
      ].join(' '),
    )
    .bind(claimedAt + receivingLifetime, hash, claimedAt, ...instance)
    .first<ClaimedUpload>()
  if (!upload) return 404

  let status: number
  if (length === null) status = 411
  else if (!/^[0-9]+$/.test(length) || Number(length) !== upload.size || (!body && upload.size !== 0))
    status = 400
  else if (upload.size > runtime.config.maxUploadBytes) status = 413
  else {
    try {
      status = await storeUpload(bucket, upload, body)
    } catch {
      status = 503
    }
  }

  const failureSql = "UPDATE uploads SET state = 'failed' WHERE token_hash = ? AND state = 'receiving'"
  if (status === 204) {
    const now = Date.now()
    const { memberId, slug, path, size, sha256 } = upload
    const [stored] = await db.batch([
      db
        .prepare(
          [
            `UPDATE uploads SET state = 'stored', expires_at = ?1 WHERE token_hash = ?2 AND state = 'receiving'
          AND expires_at > ?3
          AND (SELECT epoch FROM blob_purge_epoch WHERE singleton = 1) = ?4
          AND NOT EXISTS (SELECT 1 FROM blob_purge_claims WHERE sha256 = uploads.sha256) AND`,
            validPutIssuer(instance.length ? '?5' : undefined),
          ].join(' '),
        )
        .bind(now + publishLifetime, hash, now, upload.epoch, ...instance),
      auditChange(db, now, memberId, 'upload.store', { slug, path, size, sha256 }),
      db.prepare(failureSql).bind(hash),
    ])
    return stored.meta.changes === 1 ? 204 : 409
  }
  await db.prepare(failureSql).bind(hash).run()
  return status
}
