import { base64url } from 'jose'
import { z } from 'zod'
import type { Config, Runtime } from '../config'
import { ArtefactError, checkMember, decodeCursor } from './artefacts'
import { auditChange, type Member } from './index'
import { trimLookahead } from './pagination'
import { resolveTarget } from './short-targets'
import { maxStatsDays, shortLinkVisits, type Visit, visitStats } from './visits'

const codePattern = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/
const reservedCodes = [
  'favicon.ico',
  'apple-touch-icon.png',
  'favicon.svg',
  'logo.svg',
  'style.css',
  'robots.txt',
]
const codeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
export const maxShortLinkQuery = 200
const pageSize = 50
const visitPageSize = 500

const listCursor = z.tuple([z.string(), z.string()])
const visitCursor = z.tuple([z.string().nullable(), z.int().nonnegative().nullable(), z.int(), z.int()])
const visitSelect = `SELECT v.id AS id, l.code, v.at AS at, v.country, v.referrer_host AS referrerHost, v.bot,
  v.browser FROM short_link_visits v JOIN short_links l ON l.id = v.short_link_id WHERE`

// Binds ?4 to the share link of the new target, or null for an external target.
const activeShare = `(?4 IS NULL OR EXISTS (SELECT 1 FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
  WHERE s.id = ?4 AND s.revoked_at IS NULL AND a.deleted_at IS NULL))`
const linkColumns = `l.id, l.code, l.target_url AS targetUrl, l.share_link_id AS shareLinkId, a.slug,
  s.revoked_at AS revokedAt, a.deleted_at AS deletedAt, l.visits, l.non_bot_visits AS nonBotVisits,
  l.created_by AS creatorId, m.name AS creatorName, m.kind AS creatorKind, l.created_at AS createdAt,
  l.updated_at AS updatedAt
  FROM short_links l JOIN members m ON m.id = l.created_by
  LEFT JOIN share_links s ON s.id = l.share_link_id LEFT JOIN artefacts a ON a.id = s.artefact_id`

type LinkRow = {
  id: string
  code: string
  targetUrl: string | null
  shareLinkId: string | null
  slug: string | null
  revokedAt: number | null
  deletedAt: number | null
  visits: number
  nonBotVisits: number
  creatorId: string
  creatorName: string
  creatorKind: Member['kind']
  createdAt: number
  updatedAt: number
}

export function isShortCode(code: string) {
  return codePattern.test(code) && !reservedCodes.includes(code.toLowerCase())
}

function checkCode(code: string) {
  if (!isShortCode(code))
    throw new ArtefactError(
      'invalid_input',
      'A code has 1–64 characters from A–Z a–z 0–9 . _ ~ -, starts with a letter or digit, and is not a reserved file name',
    )
}

function generateCode() {
  let code = ''
  while (code.length < 7) {
    // 248 = 4 × 62: rejecting higher bytes keeps every character equally likely.
    for (const byte of crypto.getRandomValues(new Uint8Array(8)))
      if (byte < 248 && code.length < 7) code += codeAlphabet[byte % 62]
  }
  return code
}

function auditDetail(code: string, { url, shareLinkId }: { url: string | null; shareLinkId: string | null }) {
  return url === null ? { code, shareLinkId } : { code, url }
}

function shortLink(config: Config, row: LinkRow) {
  return {
    id: row.id,
    code: row.code,
    url: `${config.shortOrigin}/${row.code}`,
    target:
      row.targetUrl === null
        ? {
            type: 'share' as const,
            shareLinkId: row.shareLinkId,
            slug: row.slug,
            active: row.slug !== null && row.revokedAt === null && row.deletedAt === null,
          }
        : { type: 'url' as const, url: row.targetUrl },
    visits: row.visits,
    nonBotVisits: row.nonBotVisits,
    createdBy: { id: row.creatorId, name: row.creatorName, kind: row.creatorKind },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function createShortLink(
  runtime: Runtime,
  member: Member,
  input: { target: string; code?: string },
) {
  const { DB: db } = runtime.env
  checkMember(member, true)
  if (input.code !== undefined) checkCode(input.code)
  const target = await resolveTarget(db, runtime.config, input.target)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = input.code ?? generateCode()
    const now = Date.now()
    const id = crypto.randomUUID()
    const [insert, , created] = await db.batch<LinkRow>([
      db
        .prepare(`INSERT INTO short_links (id, code, target_url, share_link_id, created_by, created_at, updated_by,
          updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?5, ?6 WHERE ${activeShare} ON CONFLICT(code) DO NOTHING`)
        .bind(id, code, target.url, target.shareLinkId, member.id, now),
      auditChange(db, now, member.id, 'short.create', auditDetail(code, target), target.artefactId),
      db.prepare(`SELECT ${linkColumns} WHERE l.id = ?`).bind(id),
    ])
    if (insert.meta.changes === 1) return shortLink(runtime.config, created.results[0])
    if (!(await db.prepare('SELECT 1 FROM short_links WHERE code = ?').bind(code).first()))
      throw new ArtefactError('not_found', 'The share link was revoked or its artefact deleted')
    if (input.code !== undefined) throw new ArtefactError('conflict', 'This code is already in use')
  }
  throw new ArtefactError('conflict', 'No free code was found; try again')
}

export async function updateShortLink(
  runtime: Runtime,
  member: Member,
  input: { code: string; target: string },
  expectedId?: string,
) {
  const { DB: db } = runtime.env
  checkMember(member, true)
  checkCode(input.code)
  const target = await resolveTarget(db, runtime.config, input.target)
  const now = Date.now()
  // The final read returns the row as this batch left it, before any later write.
  const [update, , updated] = await db.batch<LinkRow>([
    db
      .prepare(`UPDATE short_links SET target_url = ?3, share_link_id = ?4, updated_by = ?5, updated_at = ?6
        WHERE code = ?2 AND (?1 IS NULL OR id = ?1) AND ${activeShare}`)
      .bind(expectedId ?? null, input.code, target.url, target.shareLinkId, member.id, now),
    auditChange(db, now, member.id, 'short.update', auditDetail(input.code, target), target.artefactId),
    db.prepare(`SELECT ${linkColumns} WHERE l.code = ?`).bind(input.code),
  ])
  if (update.meta.changes !== 1) {
    const exists = await db
      .prepare('SELECT 1 FROM short_links WHERE code = ?1 AND (?2 IS NULL OR id = ?2)')
      .bind(input.code, expectedId ?? null)
      .first()
    throw new ArtefactError(
      'not_found',
      exists ? 'The share link was revoked or its artefact deleted' : 'No short link has this code',
    )
  }
  return shortLink(runtime.config, updated.results[0])
}

export async function deleteShortLink(
  { env: { DB: db } }: Runtime,
  member: Member,
  code: string,
  expectedId?: string,
) {
  checkMember(member, true)
  checkCode(code)
  // The audit row reads the target inside the deleting transaction, so it describes what was deleted.
  const [, deleted] = await db.batch([
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
        SELECT ?3, ?4, ?5, 'short.delete', s.artefact_id, CASE WHEN l.target_url IS NULL
          THEN json_object('code', l.code, 'shareLinkId', l.share_link_id)
          ELSE json_object('code', l.code, 'url', l.target_url) END
        FROM short_links l LEFT JOIN share_links s ON s.id = l.share_link_id
        WHERE l.code = ?1 AND (?2 IS NULL OR l.id = ?2)`)
      .bind(code, expectedId ?? null, crypto.randomUUID(), Date.now(), member.id),
    // Visits go with the link through ON DELETE CASCADE.
    db
      .prepare('DELETE FROM short_links WHERE code = ?1 AND (?2 IS NULL OR id = ?2)')
      .bind(code, expectedId ?? null),
  ])
  // D1 counts the cascaded visit rows in `changes`.
  if (deleted.meta.changes === 0) throw new ArtefactError('not_found', 'No short link has this code')
}

export async function listShortLinks(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  query = '',
  cursor?: string,
) {
  checkMember(member)
  if (query.length > maxShortLinkQuery) throw new ArtefactError('invalid_input', 'The query is too long')
  const after = cursor === undefined ? null : decodeCursor(cursor, listCursor)
  if (after && after[0] !== query)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different query')
  const { results } = await db
    .prepare(`SELECT ${linkColumns}
      WHERE (?1 = '' OR instr(lower(l.code), ?1) > 0 OR instr(lower(l.target_url), ?1) > 0)
      AND l.code > ?2 ORDER BY l.code LIMIT ?3`)
    .bind(
      query.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
      // Codes are never empty, so '' starts the index scan at the first code.
      after?.[1] ?? '',
      pageSize + 1,
    )
    .all<LinkRow>()
  const last = trimLookahead(results, pageSize)
  return {
    shortLinks: results.map((row) => shortLink(config, row)),
    nextCursor: last ? base64url.encode(JSON.stringify([query, last.code])) : undefined,
  }
}

export async function shortLinkStats(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  code: string,
  days = 30,
) {
  checkMember(member)
  checkCode(code)
  if (!Number.isInteger(days) || days < 1 || days > maxStatsDays)
    throw new ArtefactError('invalid_input', `Days must be an integer from 1 to ${maxStatsDays}`)
  const id = await db.prepare('SELECT id FROM short_links WHERE code = ?').bind(code).first<string>('id')
  if (!id) throw new ArtefactError('not_found', 'No short link has this code')
  // Totals and breakdowns come from one batch, so one snapshot.
  const linkRow = db.prepare(`SELECT ${linkColumns} WHERE l.id = ?`).bind(id)
  const { head, stats } = await visitStats<LinkRow>(db, shortLinkVisits, id, days, Date.now(), linkRow)
  if (!head) throw new ArtefactError('not_found', 'No short link has this code')
  return { ...shortLink(config, head), stats }
}

export async function listShortLinkVisits(
  { env: { DB: db } }: Runtime,
  member: Member,
  { code, since, cursor }: { code?: string; since?: number; cursor?: string },
) {
  checkMember(member)
  const after = cursor === undefined ? null : decodeCursor(cursor, visitCursor)
  if (after && (after[0] !== (code ?? null) || after[1] !== (since ?? null)))
    throw new ArtefactError('invalid_input', 'Cursor belongs to different filters')
  let linkId: string | null = null
  if (code !== undefined) {
    checkCode(code)
    linkId = await db.prepare('SELECT id FROM short_links WHERE code = ?').bind(code).first<string>('id')
    if (!linkId) throw new ArtefactError('not_found', 'No short link has this code')
  }
  const link = linkId === null ? '?1 IS NULL' : 'v.short_link_id = ?1'
  // Seek the index at the cursor: the rest of its millisecond by visit ID, then later visits.
  // A cursor before `since` excludes no visit that `since` keeps.
  const resume = after !== null && after[2] >= (since ?? 0)
  const query = resume
    ? [visitSelect, link, 'AND v.at = ?2 AND v.id > ?3 UNION ALL', visitSelect, link, 'AND v.at > ?2']
    : [visitSelect, link, 'AND v.at >= ?2']
  const { results } = await db
    .prepare([...query, 'ORDER BY at, id LIMIT', visitPageSize + 1].join(' '))
    .bind(linkId, ...(resume ? [after[2], after[3]] : [since ?? 0]))
    .all<{ id: number; code: string; at: number } & Omit<Visit, 'bot'> & { bot: number }>()
  const last = trimLookahead(results, visitPageSize)
  return {
    visits: results.map(({ id: _id, bot, ...visit }) => ({ ...visit, bot: bot === 1 })),
    nextCursor: last
      ? base64url.encode(JSON.stringify([code ?? null, since ?? null, last.at, last.id]))
      : undefined,
  }
}
