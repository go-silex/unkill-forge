import type { Config, Runtime } from '../config'
import { type ArtefactHead, liveHead } from './artefact-head'
import type { BrowserSession } from './index'
import { sessionRuntime } from './mcp-authority'
import { type OperationContext, runOperation } from './operation'
import { signRead, verifyRead } from './read-signature'
import { expiredRevisionSql, openingMs, supersededBefore } from './revision-expiry'

// One allowed protected opening (ADR-0002 §5): the document and revision its resources come from, and
// how many times the document had been deleted before the decision.
export type Opening = { artefactId: string; revision: number; deletions: number }

const signedOpening =
  /^([1-9]\d{0,8})\.(\d{13})\.([A-Za-z0-9-]{1,64})\.(op-[A-Za-z0-9_-]{43})\.(0|[1-9]\d{0,8})\.([A-Za-z0-9_-]{43})$/

// Everything the opening is bound to besides what it carries: the address it was decided at and the
// session, without which it opens nothing.
function binding({ idHash, provider, subject }: BrowserSession, address: string, carried: string[]) {
  return JSON.stringify([...carried, address, idHash, provider, subject])
}

// One decision of the read origin: one lookup, then `resolve` at the head this decision read, under
// the same session guard.
export async function decideRead<T>(
  runtime: Runtime,
  session: BrowserSession,
  operation: string,
  { slug, id }: { slug: string; id: string },
  resolve: (db: D1Database, head: ArtefactHead, operationId: string) => Promise<T>,
): Promise<T> {
  const guarded = sessionRuntime(runtime, session)
  const caller = { credential: { type: 'session' as const, session }, member: session.member }
  const decide = async ({ actor, operationId }: OperationContext) => {
    if (!operationId) throw new Error('A protected read is bound to its operation')
    const { DB: db } = guarded.env
    return resolve(db, await liveHead(db, actor, slug, 'reader', id), operationId)
  }
  return runOperation(guarded, operation, caller, decide, { id })
}

// Every opening of one address ends with the address, `openingMs` after it was issued: none can
// outlast another decided there. The address precedes the decision, so the opening ends before its
// revision can expire.
export async function signOpening(
  config: Config,
  session: BrowserSession,
  address: string,
  {
    artefactId,
    revision,
    deletions,
    operationId,
    issuedAt,
  }: Opening & { operationId: string; issuedAt: number },
) {
  const carried = [String(revision), String(issuedAt + openingMs), artefactId, operationId, String(deletions)]
  const mac = await signRead(config, 'read-opening', binding(session, address, carried))
  return [...carried, mac].join('.')
}

// The opening a signed value stands for at this address, for this session and within its lifetime.
async function verifyOpening(
  config: Config,
  session: BrowserSession,
  address: string,
  value: string,
): Promise<Opening | null> {
  const match = signedOpening.exec(value)
  if (!match) return null
  const carried = match.slice(1, 6)
  const [revision, expiresAt, artefactId, , deletions] = carried
  if (Number(expiresAt) <= Date.now()) return null
  const valid = await verifyRead(config, 'read-opening', binding(session, address, carried), match[6])
  return valid ? { artefactId, revision: Number(revision), deletions: Number(deletions) } : null
}

// How many times document ?1 was deleted. Its audit entry commits with each deletion and is never
// removed, so a restore does not lower the count, whatever the clock.
const deletionsSql =
  "SELECT count(*) AS deletions FROM audit_log WHERE artefact_id = ?1 AND action = 'artefact.delete'"

// Read before the decision: a deletion during it ends the opening it gives.
export async function deletionCount(db: D1Database, artefactId: string) {
  return (await db.prepare(deletionsSql).bind(artefactId).first<number>('deletions')) ?? 0
}

const liveSql = [
  `SELECT 1 AS live FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = ?2
    WHERE a.id = ?1 AND a.deleted_at IS NULL AND ?5 = (`,
  deletionsSql,
  ') AND NOT',
  expiredRevisionSql('r', 'a.current_revision', '?3', '?4'),
].join(' ')

export async function openingsAt(
  config: Config,
  session: BrowserSession,
  address: string,
  values: string[],
): Promise<Opening[]> {
  const openings = await Promise.all(values.map((value) => verifyOpening(config, session, address, value)))
  return openings.filter((opening) => opening !== null)
}

// The one rule for a resource asked at an opening's address: a live signed opening of this document
// stands for its decision until it ends. It names the session, the document and the revision, never the
// page that asks: pages share an origin, so no request can prove which one sent it. The answer found at
// its revision counts only if the opening still lives afterwards.
export async function boundAnswer<T>(
  runtime: Runtime,
  openings: Opening[],
  artefactId: string,
  find: (revision: number) => Promise<T>,
): Promise<T | 'ambiguous' | null> {
  const [opening, ...others] = openings.filter((candidate) => candidate.artefactId === artefactId)
  if (!opening) return null
  if (others.some(({ revision }) => revision !== opening.revision)) return 'ambiguous'
  const answer = await find(opening.revision)
  return (await openingLives(runtime, opening)) ? answer : null
}

async function openingLives({ config, env }: Runtime, { artefactId, revision, deletions }: Opening) {
  const live = await env.DB.prepare(liveSql)
    .bind(artefactId, revision, config.revisionRetention, supersededBefore(config, Date.now()), deletions)
    .first<number>('live')
  return live !== null
}

// Whether a page opened at `since` or later can only show the current head: nothing replaced a revision
// since then. The first revision replaced none.
export async function headSettled(db: D1Database, artefactId: string, since: number) {
  const settled = await db
    .prepare(
      `SELECT 1 AS settled FROM artefacts a
        JOIN revisions r ON r.artefact_id = a.id AND r.number = a.current_revision
        WHERE a.id = ? AND (r.number = 1 OR r.created_at < ?)`,
    )
    .bind(artefactId, since)
    .first<number>('settled')
  return settled !== null
}
