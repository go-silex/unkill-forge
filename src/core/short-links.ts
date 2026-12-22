import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import type { Actor } from './actor-projection'
import { requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { decodeCursor, guardedActor } from './artefact-head'
import { auditGuarded, refusedChange } from './audit'
import { trimLookahead } from './pagination'
import {
  accessibleShortLinkSql,
  type LinkRow,
  linkColumns,
  requireShortLink,
  requireUnchangedShortLink,
  type ShortLinkState,
  shortLink,
} from './short-link-access'
import { manageableNewTarget, resolveTarget } from './short-targets'
import { maxStatsDays, shortLinkVisits, type Visit, visitStats } from './visits'

// The one owner of short-link decisions. Each reads the operation's actor, and every write checks again
// in its own statement, with the same facts, the link's ID and destination, access to it and Manager
// rank on the submitted share target. A refused write aborts its whole batch (`auditGuarded`), and the
// decision is read again to report it. Public redirects (`short-redirect.ts`) never come through here.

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
  actor: Actor,
  input: { target: string; code?: string },
) {
  const { DB: db } = runtime.env
  requireMember(actor, 'internal')
  if (input.code !== undefined) checkCode(input.code)
  const target = await resolveTarget(db, runtime.config, actor, input.target)
  const guarded = guardedActor(actor, 'a', 7)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = input.code ?? generateCode()
    const now = Date.now()
    const id = crypto.randomUUID()
    try {
      const created = await db.batch<LinkRow>([
        ...guarded.first,
        db
          .prepare(
            [
              `INSERT INTO short_links (id, code, target_url, share_link_id, created_by, created_at, updated_by,
            updated_at) SELECT ?1, ?2, ?3, ?4, ?7, ?5, ?7, ?5 WHERE`,
              guarded.internal,
              'AND',
              manageableNewTarget(guarded, '?6'),
              'ON CONFLICT(code) DO NOTHING',
            ].join(' '),
          )
          .bind(id, code, target.url, target.shareLinkId, now, target.slug, ...guarded.values),
        auditGuarded(db, now, actor.id, 'short.create', auditDetail(code, target), target.artefactId),
        db.prepare(['SELECT', linkColumns, 'WHERE l.id = ?'].join(' ')).bind(id),
      ])
      return shortLink(runtime.config, created[created.length - 1].results[0])
    } catch (error) {
      if (!refusedChange(error)) throw error
    }
    const current = guardedActor(actor, 'a', 1)
    const internal = await db
      .prepare(['SELECT 1 WHERE', current.internal].join(' '))
      .bind(...current.values)
      .first()
    if (!internal) throw new ArtefactError('forbidden', 'An active internal member is required')
    if (target.shareLinkId) await resolveTarget(db, runtime.config, actor, input.target)
    if (input.code !== undefined) throw new ArtefactError('conflict', 'This code is already in use')
  }
  throw new ArtefactError('conflict', 'No free code was found; try again')
}

export async function updateShortLink(
  runtime: Runtime,
  actor: Actor,
  input: { code: string; target: string },
  expected?: ShortLinkState,
) {
  const { DB: db } = runtime.env
  requireMember(actor, 'internal')
  checkCode(input.code)
  const link = await requireUnchangedShortLink(db, actor, input.code, expected)
  const target = await resolveTarget(db, runtime.config, actor, input.target)
  const now = Date.now()
  const guarded = guardedActor(actor, 'a', 9)
  try {
    // The final read returns the row as this batch left it, before any later write.
    const updated = await db.batch<LinkRow>([
      ...guarded.first,
      db
        .prepare(
          [
            `UPDATE short_links AS l SET target_url = ?3, share_link_id = ?4, updated_by = ?9, updated_at = ?5
          WHERE code = ?2 AND id = ?1 AND target_url IS ?6 AND share_link_id IS ?7 AND`,
            accessibleShortLinkSql(guarded),
            'AND',
            manageableNewTarget(guarded, '?8'),
          ].join(' '),
        )
        .bind(
          link.id,
          input.code,
          target.url,
          target.shareLinkId,
          now,
          link.targetUrl,
          link.shareLinkId,
          target.slug,
          ...guarded.values,
        ),
      auditGuarded(db, now, actor.id, 'short.update', auditDetail(input.code, target), target.artefactId),
      db.prepare(['SELECT', linkColumns, 'WHERE l.id = ?'].join(' ')).bind(link.id),
    ])
    return shortLink(runtime.config, updated[updated.length - 1].results[0])
  } catch (error) {
    if (!refusedChange(error)) throw error
  }
  await requireUnchangedShortLink(db, actor, input.code, link)
  if (target.shareLinkId) await resolveTarget(db, runtime.config, actor, input.target)
  throw new ArtefactError('conflict', 'The short link has changed')
}

export async function deleteShortLink(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  code: string,
  expected?: ShortLinkState,
) {
  requireMember(actor, 'internal')
  checkCode(code)
  const link = await requireUnchangedShortLink(db, actor, code, expected)
  const detail = auditDetail(code, { url: link.targetUrl, shareLinkId: link.shareLinkId })
  const guarded = guardedActor(actor, 'a', 5)
  try {
    await db.batch([
      ...guarded.first,
      // Visits go with the link through ON DELETE CASCADE, which SQL `changes()` does not count.
      db
        .prepare(
          [
            'DELETE FROM short_links AS l WHERE code = ?1 AND id = ?2 AND target_url IS ?3',
            'AND share_link_id IS ?4 AND',
            accessibleShortLinkSql(guarded),
          ].join(' '),
        )
        .bind(code, link.id, link.targetUrl, link.shareLinkId, ...guarded.values),
      // The deletion matched this destination, so the entry describes what was deleted.
      auditGuarded(db, Date.now(), actor.id, 'short.delete', detail, link.artefactId),
    ])
    return
  } catch (error) {
    if (!refusedChange(error)) throw error
  }
  await requireUnchangedShortLink(db, actor, code, link)
  throw new ArtefactError('conflict', 'The short link has changed')
}

export async function listShortLinks(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  query = '',
  cursor?: string,
) {
  requireMember(actor, 'internal')
  if (query.length > maxShortLinkQuery) throw new ArtefactError('invalid_input', 'The query is too long')
  const after = cursor === undefined ? null : decodeCursor(cursor, listCursor)
  if (after && after[0] !== query)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different query')
  const guarded = guardedActor(actor, 'a', 4)
  const { results } = await db
    .prepare(
      [
        'SELECT',
        linkColumns,
        `WHERE (?1 = '' OR instr(lower(l.code), ?1) > 0 OR instr(lower(l.target_url), ?1) > 0)
      AND l.code > ?2 AND`,
        accessibleShortLinkSql(guarded),
        'ORDER BY l.code LIMIT ?3',
      ].join(' '),
    )
    .bind(
      query.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
      // Codes are never empty, so '' starts the index scan at the first code.
      after?.[1] ?? '',
      pageSize + 1,
      ...guarded.values,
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
  actor: Actor,
  code: string,
  days = 30,
  expectedId?: string,
) {
  requireMember(actor, 'internal')
  checkCode(code)
  if (!Number.isInteger(days) || days < 1 || days > maxStatsDays)
    throw new ArtefactError('invalid_input', `Days must be an integer from 1 to ${maxStatsDays}`)
  const { id } = await requireShortLink(db, actor, code, expectedId)
  const guarded = guardedActor(actor, 'a', 2)
  // Totals and breakdowns come from one batch, so one snapshot.
  const linkRow = db
    .prepare(['SELECT', linkColumns, 'WHERE l.id = ?1 AND', accessibleShortLinkSql(guarded)].join(' '))
    .bind(id, ...guarded.values)
  const { head, stats } = await visitStats<LinkRow>(db, shortLinkVisits, id, days, Date.now(), linkRow)
  if (!head) throw new ArtefactError('not_found', 'No short link has this code')
  return { ...shortLink(config, head), stats }
}

export async function listShortLinkVisits(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  { code, since, cursor }: { code?: string; since?: number; cursor?: string },
  expectedId?: string,
) {
  requireMember(actor, 'internal')
  const after = cursor === undefined ? null : decodeCursor(cursor, visitCursor)
  if (after && (after[0] !== (code ?? null) || after[1] !== (since ?? null)))
    throw new ArtefactError('invalid_input', 'Cursor belongs to different filters')
  let linkId: string | null = null
  if (code !== undefined) {
    checkCode(code)
    linkId = (await requireShortLink(db, actor, code, expectedId)).id
  }
  const guarded = guardedActor(actor, 'a', 4)
  const select = [visitSelect, accessibleShortLinkSql(guarded), 'AND'].join(' ')
  const link = linkId === null ? '?1 IS NULL' : 'v.short_link_id = ?1'
  // Seek the index at the cursor: the rest of its millisecond by visit ID, then later visits.
  // A cursor before `since` excludes no visit that `since` keeps.
  const resume = after !== null && after[2] >= (since ?? 0)
  const query = resume
    ? [select, link, 'AND v.at = ?2 AND v.id > ?3 UNION ALL', select, link, 'AND v.at > ?2']
    : [select, link, 'AND v.at >= ?2']
  const { results } = await db
    .prepare([...query, 'ORDER BY at, id LIMIT', visitPageSize + 1].join(' '))
    .bind(linkId, resume ? after[2] : (since ?? 0), resume ? after[3] : null, ...guarded.values)
    .all<{ id: number; code: string; at: number } & Omit<Visit, 'bot'> & { bot: number }>()
  const last = trimLookahead(results, visitPageSize)
  return {
    visits: results.map(({ id: _id, bot, ...visit }) => ({ ...visit, bot: bot === 1 })),
    nextCursor: last
      ? base64url.encode(JSON.stringify([code ?? null, since ?? null, last.at, last.id]))
      : undefined,
  }
}
