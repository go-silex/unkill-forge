import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import { activeInternalSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { decodeCursor } from './artefacts'
import { auditChange, type Member } from './index'
import { trimLookahead } from './pagination'
import {
  accessibleShortLinkSql,
  type LinkRow,
  linkColumns,
  requireShortLink,
  shortLink,
} from './short-link-access'
import { manageableNewTarget, resolveTarget } from './short-targets'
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
const visitSelect = [
  `SELECT v.id AS id, l.code, v.at AS at, v.country, v.referrer_host AS referrerHost, v.bot,
  v.browser FROM short_link_visits v JOIN short_links l ON l.id = v.short_link_id WHERE`,
  accessibleShortLinkSql('?4'),
  'AND',
].join(' ')
const actorAndTarget = [activeInternalSql('?5'), 'AND', manageableNewTarget].join(' ')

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

export async function createShortLink(
  runtime: Runtime,
  member: Member,
  input: { target: string; code?: string },
) {
  const { DB: db } = runtime.env
  requireMember(member, 'internal')
  if (input.code !== undefined) checkCode(input.code)
  const target = await resolveTarget(db, runtime.config, member.id, input.target)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = input.code ?? generateCode()
    const now = Date.now()
    const id = crypto.randomUUID()
    const [insert, , created] = await db.batch<LinkRow>([
      db
        .prepare(
          [
            `INSERT INTO short_links (id, code, target_url, share_link_id, created_by, created_at, updated_by,
          updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?5, ?6 WHERE`,
            actorAndTarget,
            'ON CONFLICT(code) DO NOTHING',
          ].join(' '),
        )
        .bind(id, code, target.url, target.shareLinkId, member.id, now),
      auditChange(db, now, member.id, 'short.create', auditDetail(code, target), target.artefactId),
      db.prepare(`SELECT ${linkColumns} WHERE l.id = ?`).bind(id),
    ])
    if (insert.meta.changes === 1) return shortLink(runtime.config, created.results[0])
    if (
      !(await db
        .prepare(['SELECT 1 WHERE', activeInternalSql('?1')].join(' '))
        .bind(member.id)
        .first())
    )
      throw new ArtefactError('forbidden', 'An active internal member is required')
    if (target.shareLinkId) await resolveTarget(db, runtime.config, member.id, input.target)
    if (!(await db.prepare('SELECT 1 FROM short_links WHERE code = ?').bind(code).first()))
      throw new ArtefactError('not_found', 'No active share link of a live artefact has this URL')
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
  requireMember(member, 'internal')
  checkCode(input.code)
  const id = await requireShortLink(db, member.id, input.code, expectedId)
  const target = await resolveTarget(db, runtime.config, member.id, input.target)
  const now = Date.now()
  // The final read returns the row as this batch left it, before any later write.
  const [update, , updated] = await db.batch<LinkRow>([
    db
      .prepare(
        [
          `UPDATE short_links AS l SET target_url = ?3, share_link_id = ?4, updated_by = ?5, updated_at = ?6
        WHERE code = ?2 AND id = ?1 AND`,
          accessibleShortLinkSql('?5'),
          'AND',
          manageableNewTarget,
        ].join(' '),
      )
      .bind(id, input.code, target.url, target.shareLinkId, member.id, now),
    auditChange(db, now, member.id, 'short.update', auditDetail(input.code, target), target.artefactId),
    db.prepare(['SELECT', linkColumns, 'WHERE l.id = ?'].join(' ')).bind(id),
  ])
  if (update.meta.changes !== 1) {
    await requireShortLink(db, member.id, input.code, id)
    if (target.shareLinkId) await resolveTarget(db, runtime.config, member.id, input.target)
    throw new ArtefactError('not_found', 'No short link has this code')
  }
  return shortLink(runtime.config, updated.results[0])
}

export async function deleteShortLink(
  { env: { DB: db } }: Runtime,
  member: Member,
  code: string,
  expectedId?: string,
) {
  requireMember(member, 'internal')
  checkCode(code)
  // The audit row reads the target inside the deleting transaction, so it describes what was deleted.
  const [, deleted] = await db.batch([
    db
      .prepare(
        [
          `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
        SELECT ?3, ?4, ?5, 'short.delete', s.artefact_id, CASE WHEN l.target_url IS NULL
          THEN json_object('code', l.code, 'shareLinkId', l.share_link_id)
          ELSE json_object('code', l.code, 'url', l.target_url) END
        FROM short_links l LEFT JOIN share_links s ON s.id = l.share_link_id
        WHERE l.code = ?1 AND (?2 IS NULL OR l.id = ?2) AND`,
          accessibleShortLinkSql('?5'),
        ].join(' '),
      )
      .bind(code, expectedId ?? null, crypto.randomUUID(), Date.now(), member.id),
    // Visits go with the link through ON DELETE CASCADE.
    db
      .prepare(
        [
          'DELETE FROM short_links AS l WHERE code = ?1 AND (?2 IS NULL OR id = ?2) AND',
          accessibleShortLinkSql('?3'),
        ].join(' '),
      )
      .bind(code, expectedId ?? null, member.id),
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
  requireMember(member, 'internal')
  if (query.length > maxShortLinkQuery) throw new ArtefactError('invalid_input', 'The query is too long')
  const after = cursor === undefined ? null : decodeCursor(cursor, listCursor)
  if (after && after[0] !== query)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different query')
  const { results } = await db
    .prepare(
      [
        'SELECT',
        linkColumns,
        `WHERE (?1 = '' OR instr(lower(l.code), ?1) > 0 OR instr(lower(l.target_url), ?1) > 0)
      AND l.code > ?2 AND`,
        accessibleShortLinkSql('?4'),
        'ORDER BY l.code LIMIT ?3',
      ].join(' '),
    )
    .bind(
      query.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
      // Codes are never empty, so '' starts the index scan at the first code.
      after?.[1] ?? '',
      pageSize + 1,
      member.id,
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
  requireMember(member, 'internal')
  checkCode(code)
  if (!Number.isInteger(days) || days < 1 || days > maxStatsDays)
    throw new ArtefactError('invalid_input', `Days must be an integer from 1 to ${maxStatsDays}`)
  const id = await requireShortLink(db, member.id, code)
  // Totals and breakdowns come from one batch, so one snapshot.
  const linkRow = db
    .prepare(['SELECT', linkColumns, 'WHERE l.id = ?1 AND', accessibleShortLinkSql('?2')].join(' '))
    .bind(id, member.id)
  const { head, stats } = await visitStats<LinkRow>(db, shortLinkVisits, id, days, Date.now(), linkRow)
  if (!head) throw new ArtefactError('not_found', 'No short link has this code')
  return { ...shortLink(config, head), stats }
}

export async function listShortLinkVisits(
  { env: { DB: db } }: Runtime,
  member: Member,
  { code, since, cursor }: { code?: string; since?: number; cursor?: string },
) {
  requireMember(member, 'internal')
  const after = cursor === undefined ? null : decodeCursor(cursor, visitCursor)
  if (after && (after[0] !== (code ?? null) || after[1] !== (since ?? null)))
    throw new ArtefactError('invalid_input', 'Cursor belongs to different filters')
  let linkId: string | null = null
  if (code !== undefined) {
    checkCode(code)
    linkId = await requireShortLink(db, member.id, code)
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
    .bind(linkId, resume ? after[2] : (since ?? 0), resume ? after[3] : null, member.id)
    .all<{ id: number; code: string; at: number } & Omit<Visit, 'bot'> & { bot: number }>()
  const last = trimLookahead(results, visitPageSize)
  return {
    visits: results.map(({ id: _id, bot, ...visit }) => ({ ...visit, bot: bot === 1 })),
    nextCursor: last
      ? base64url.encode(JSON.stringify([code ?? null, since ?? null, last.at, last.id]))
      : undefined,
  }
}
