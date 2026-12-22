import type { Runtime } from '../config'
import { type ArtefactHead, liveHead } from './artefact-head'
import type { BrowserSession } from './index'
import { sessionRuntime } from './mcp-authority'
import { runOperation } from './operation'
import { signRead, verifyRead } from './read-signature'
import { expiredRevisionSql, openingMs, supersededBefore } from './revision-expiry'

// One allowed protected opening (ADR-0002 §5): the document and revision its resources come from.
export type Opening = { reference: string; artefactId: string; slug: string; revision: number }

const reference =
  /^([1-9]\d{0,8})\.(\d{13})\.([A-Za-z0-9-]{1,64})\.(op-[A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/

// Everything the opening is bound to. The reference carries only what the check cannot read
// elsewhere: the slug is in the address and the actor in the session, without which it opens nothing.
function binding({ idHash, provider, subject }: BrowserSession, slug: string, carried: string[]) {
  return JSON.stringify([...carried, slug, idHash, provider, subject])
}

// The single decision of a protected opening: one lookup, then the head this decision read. `resolve`
// finds what to show at that head under the same session guard. Nothing is stored for the opening.
export async function openArtefact<T>(
  runtime: Runtime,
  session: BrowserSession,
  operation: string,
  { slug, id }: { slug: string; id: string },
  resolve: (db: D1Database, head: ArtefactHead) => Promise<T>,
): Promise<{ opening: Opening; resolved: T }> {
  const guarded = sessionRuntime(runtime, session)
  const caller = { credential: { type: 'session' as const, session }, member: session.member }
  return runOperation(guarded, operation, caller, async ({ actor, operationId }) => {
    if (!operationId) throw new Error('A protected opening is bound to its operation')
    const { DB: db } = guarded.env
    const expiresAt = Date.now() + openingMs
    const head = await liveHead(db, actor, slug, 'reader', id)
    const resolved = await resolve(db, head)
    const { id: artefactId, revision } = head
    const carried = [String(revision), String(expiresAt), artefactId, operationId]
    const mac = await signRead(runtime.config, 'read-opening', binding(session, slug, carried))
    return { opening: { reference: [...carried, mac].join('.'), artefactId, slug, revision }, resolved }
  })
}

const liveSql = [
  `SELECT 1 AS live FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = ?2
    WHERE a.id = ?1 AND a.deleted_at IS NULL AND NOT`,
  expiredRevisionSql('r', 'a.current_revision', '?3', '?4'),
].join(' ')

// The opening a reference names, while its session, document, revision and lifetime all hold. It makes
// no lookup and says nothing about the request: only a resource of the opening may use it.
export async function liveOpening(
  { config, env: { DB: db } }: Runtime,
  session: BrowserSession,
  value: string,
  slug: string,
): Promise<Opening | null> {
  const match = reference.exec(value)
  if (!match) return null
  const carried = match.slice(1, 5)
  const [revision, expiresAt, artefactId] = carried
  const now = Date.now()
  if (Number(expiresAt) <= now) return null
  if (!(await verifyRead(config, 'read-opening', binding(session, slug, carried), match[5]))) return null
  const live = await db
    .prepare(liveSql)
    .bind(artefactId, Number(revision), config.revisionRetention, supersededBefore(config, now))
    .first<number>('live')
  return live === null ? null : { reference: value, artefactId, slug, revision: Number(revision) }
}
