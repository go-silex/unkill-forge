import { ArtefactError } from './artefact-error'
import { hashSecret } from './index'

// The share links a review showed, so that its confirmation writes against those and no others: one opened or
// revoked since then, by this same confirmation sent twice or by someone else, asks for another review.

export const accessChanged = 'access_changed'
export const changedSinceReview = () =>
  new ArtefactError('conflict', 'Access changed since the review', { reason: accessChanged })

// The active links by ID, never a key, and how many were ever made: a link made then revoked counts.
// `keepSql` compares this same text inside the batch.
const linksSql = `SELECT json_object('made', count(*), 'active',
  json(json_group_array(id ORDER BY id) FILTER (WHERE revoked_at IS NULL))) AS links
  FROM share_links WHERE artefact_id = ?1`
const keepSql = `UPDATE artefacts SET internal_access = CASE WHEN ?2 = (
  SELECT json_object('made', count(*), 'active',
    json(json_group_array(id ORDER BY id) FILTER (WHERE revoked_at IS NULL)))
  FROM share_links WHERE artefact_id = ?1) THEN internal_access END WHERE id = ?1`

const readLinks = async (db: D1Database, id: string) =>
  (await db.prepare(linksSql).bind(id).first<string>('links')) ?? ''

// How many are active, and the opaque mark of them that a confirmation sends back.
export async function reviewLinks(db: D1Database, id: string) {
  const links = await readLinks(db, id)
  const { active } = JSON.parse(links) as { active: string[] }
  return { activeLinks: active.length, linksMark: await hashSecret(links) }
}

// Refuses a mark that is no longer the current one, else gives the statement that keeps it so in the batch:
// before anything else is written there, it aborts the batch once the links are not those just read.
export async function reviewedLinksGuard(db: D1Database, id: string, mark: string) {
  const links = await readLinks(db, id)
  if ((await hashSecret(links)) !== mark) throw changedSinceReview()
  return db.prepare(keepSql).bind(id, links)
}
