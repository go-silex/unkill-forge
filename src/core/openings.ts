import type { Config, Runtime } from '../config'
import { type ArtefactHead, liveHead } from './artefact-head'
import type { BrowserSession } from './index'
import { sessionRuntime } from './mcp-authority'
import { runOperation } from './operation'
import { signRead, verifyRead } from './read-signature'
import { expiredRevisionSql, openingMs, supersededBefore } from './revision-expiry'

// One allowed protected opening (ADR-0002 §5): the document and revision its resources come from.
export type Opening = { artefactId: string; revision: number }

const signedOpening =
  /^([1-9]\d{0,8})\.(\d{13})\.([A-Za-z0-9-]{1,64})\.(op-[A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/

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
  return runOperation(guarded, operation, caller, async ({ actor, operationId }) => {
    if (!operationId) throw new Error('A protected read is bound to its operation')
    const { DB: db } = guarded.env
    return resolve(db, await liveHead(db, actor, slug, 'reader', id), operationId)
  })
}

// Every opening of one address ends with the address, `openingMs` after it was issued: none can
// outlast another decided there. The address precedes the decision, so the opening ends before its
// revision can expire.
export async function signOpening(
  config: Config,
  session: BrowserSession,
  address: string,
  { artefactId, revision, operationId, issuedAt }: Opening & { operationId: string; issuedAt: number },
) {
  const carried = [String(revision), String(issuedAt + openingMs), artefactId, operationId]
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
  const carried = match.slice(1, 5)
  const [revision, expiresAt, artefactId] = carried
  if (Number(expiresAt) <= Date.now()) return null
  const valid = await verifyRead(config, 'read-opening', binding(session, address, carried), match[5])
  return valid ? { artefactId, revision: Number(revision) } : null
}

const liveSql = [
  `SELECT 1 AS live FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = ?2
    WHERE a.id = ?1 AND a.deleted_at IS NULL AND NOT`,
  expiredRevisionSql('r', 'a.current_revision', '?3', '?4'),
].join(' ')

export async function openingsAt(
  config: Config,
  session: BrowserSession,
  address: string,
  values: string[],
): Promise<BoundOpening[]> {
  const openings = await Promise.all(
    values.map(async (value) => {
      const opening = await verifyOpening(config, session, address, value)
      return opening && { ...opening, value }
    }),
  )
  return openings.filter((opening) => opening !== null)
}

type BoundOpening = Opening & { value: string }

// The one rule for a resource asked at an opening's address. Which revision: the only one opened
// there. Whether a decision is still needed: always, except for the document loaded `last`.
export async function boundRevision(
  runtime: Runtime,
  openings: BoundOpening[],
  artefactId: string,
  last: string | null,
): Promise<
  { kind: 'none' } | { kind: 'ambiguous' } | { kind: 'bound'; opening: Opening; excepted: boolean }
> {
  const [opening, ...others] = openings.filter((candidate) => candidate.artefactId === artefactId)
  if (!opening) return { kind: 'none' }
  if (others.some(({ revision }) => revision !== opening.revision)) return { kind: 'ambiguous' }
  if (!(await openingLives(runtime, opening))) return { kind: 'none' }
  return { kind: 'bound', opening, excepted: [opening, ...others].some(({ value }) => value === last) }
}

async function openingLives({ config, env }: Runtime, { artefactId, revision }: Opening) {
  const live = await env.DB.prepare(liveSql)
    .bind(artefactId, revision, config.revisionRetention, supersededBefore(config, Date.now()))
    .first<number>('live')
  return live !== null
}

// Whether a page opened at `since` or later can only show this head: nothing replaced a revision
// since then. The first revision replaced none.
export async function headSettled(db: D1Database, { id, revision }: ArtefactHead, since: number) {
  if (revision === 1) return true
  const createdAt = await db
    .prepare('SELECT created_at AS createdAt FROM revisions WHERE artefact_id = ? AND number = ?')
    .bind(id, revision)
    .first<number>('createdAt')
  return createdAt !== null && createdAt < since
}
