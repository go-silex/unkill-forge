import type { Runtime } from '../config'
import { ArtefactError, HiddenArtefactError } from './artefact-error'
import { arrivalId, noDocument } from './artefact-head'
import type { BrowserSession, Grant } from './index'
import { grantBindings, grantCredentialSource, liveGrantSource } from './oauth-grants'

type TokenAuthority = { memberId: string; generation: number; tokenId: string }
type McpAuthority = TokenAuthority | (Grant & { grantId: string })

const denied = 'forge_mcp_credential_revoked'
const replaced = 'forge_document_replaced'

export class McpCredentialRevoked extends ArtefactError {
  constructor() {
    super('forbidden', 'This credential is no longer valid')
  }
}

// Standalone, the guard also requires the local member's status and affiliation. For a delegated
// actor it keeps credential validity only (generation and revocation): the operation's facts replace
// the local business facts in the projected guards.
function guard(db: D1Database, authority: McpAuthority, delegated: boolean) {
  const apiToken = 'tokenId' in authority
  const tokenSource = `FROM members m JOIN api_tokens t ON t.member_id = m.id
      WHERE m.id = ? AND m.generation = ? AND t.id = ? AND t.revoked_at IS NULL`
  const source = apiToken
    ? tokenSource.concat(delegated ? '' : " AND m.status = 'active' AND m.affiliation = 'internal'")
    : delegated
      ? grantCredentialSource
      : liveGrantSource
  // D1 stops and rolls back a batch on a statement error. A valid credential never evaluates the bad path.
  return db
    .prepare(`SELECT CASE WHEN NOT EXISTS (SELECT 1 ${source}) THEN json_extract('{}', '${denied}') END`)
    .bind(
      ...(apiToken
        ? [authority.memberId, authority.generation, authority.tokenId]
        : grantBindings(authority, authority.grantId)),
    )
}

// Each guarded database and the one it guards.
const guarded = new WeakMap<D1Database, D1Database>()

// The database behind a credential guard. Only records of what already happened may use it, such as
// the lookup audit of an operation whose writes went through the guard.
export function unguarded(db: D1Database): D1Database {
  return guarded.get(db) ?? db
}

function unsupported(): never {
  // Only prepared queries can participate in the credential transaction.
  throw new Error('Unsupported MCP database operation')
}

export function mcpDatabase(db: D1Database, authority: McpAuthority, delegated = false): D1Database {
  return guardedDatabase(db, guard(db, authority, delegated), denied, () => new McpCredentialRevoked())
}

// The runtime of a delegated operation that names its document by slug alone, made before its lookup:
// every statement refuses unless the slug still names the document, or the vacancy, it named on arrival.
// The operation itself runs on it, so its actor's statements belong to the same database.
// `message` is the one the operation gives for a hidden document. Standalone has no lookup to outlast.
export async function documentRuntime(
  runtime: Runtime,
  slug: string,
  message = 'Artefact not found',
): Promise<Runtime> {
  if (runtime.config.authority.mode !== 'delegated') return runtime
  const id = await arrivalId(runtime.env.DB, slug)
  return pinnedRuntime(runtime, slug, id, () => new ArtefactError('not_found', message))
}

// `documentRuntime` for a publication. Only a first revision may fill a slug that named nothing on
// arrival: it requires revision 0, and its commit creates the document or conflicts. The refusal is the
// one a hidden document at the slug gives, so it does not reveal that the slug changed hands.
export async function publicationRuntime(runtime: Runtime, slug: string, expectedRevision?: number) {
  if (runtime.config.authority.mode !== 'delegated') return { on: runtime, expectedRevision }
  const id = await arrivalId(runtime.env.DB, slug)
  if (id === noDocument && !expectedRevision) return { on: runtime, expectedRevision: 0 }
  return { on: pinnedRuntime(runtime, slug, id, () => new HiddenArtefactError()), expectedRevision }
}

function pinnedRuntime(runtime: Runtime, slug: string, id: string, refusal: () => ArtefactError): Runtime {
  const db = runtime.env.DB
  const same = db
    .prepare(
      'SELECT CASE WHEN COALESCE((SELECT id FROM artefacts WHERE slug = ?), ?) <> ? THEN '.concat(
        "json_extract('{}', '",
        replaced,
        "') END",
      ),
    )
    .bind(slug, noDocument, id)
  const DB = guardedDatabase(db, same, replaced, refusal)
  return { ...runtime, env: { ...runtime.env, DB } }
}

// The runtime of a browser operation: delegated, its statements run behind the session's credential
// guard, so a session ended during the lookup commits and reads nothing.
export function sessionRuntime(runtime: Runtime, session: BrowserSession): Runtime {
  if (runtime.config.authority.mode !== 'delegated') return runtime
  return { ...runtime, env: { ...runtime.env, DB: sessionDatabase(runtime.env.DB, session.idHash) } }
}

// The credential guard of a delegated browser operation: the session is still live, unexpired, unrevoked
// and of its member's current generation when each statement runs, so a session ended during the
// operation's lookup commits nothing. Like the delegated MCP guard, it reads no local status, role or
// affiliation.
function sessionDatabase(db: D1Database, sessionHash: string): D1Database {
  return guardedDatabase(
    db,
    db
      .prepare(
        `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM sessions s JOIN members m ON m.id = s.member_id
        WHERE s.id_hash = ? AND s.expires_at > unixepoch('subsec') * 1000 AND s.revoked_at IS NULL
          AND s.generation = m.generation) THEN json_extract('{}', '`.concat(denied, "') END"),
      )
      .bind(sessionHash),
    denied,
    () => new McpCredentialRevoked(),
  )
}

// Runs every statement in one batch after `authorize`, which aborts it with `marker` in its diagnostic
// when its condition no longer holds.
function guardedDatabase(
  db: D1Database,
  authorize: D1PreparedStatement,
  marker: string,
  refusal: () => ArtefactError,
): D1Database {
  const statements = new WeakMap<D1PreparedStatement, D1PreparedStatement>()

  async function execute<T>(queries: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    try {
      return await db.batch<T>(queries)
    } catch (error) {
      if (error instanceof Error && `${error.message} ${error.cause}`.includes(marker)) throw refusal()
      throw error
    }
  }

  function wrap(query: D1PreparedStatement): D1PreparedStatement {
    async function single<T>(): Promise<D1Result<T>> {
      const [, result] = await execute<T>([authorize, query])
      return result
    }
    const statement: D1PreparedStatement = {
      bind: (...values) => wrap(query.bind(...values)),
      async first<T>(column?: string) {
        const row = (await single<Record<string, unknown>>()).results[0]
        if (!row) return null
        if (column === undefined) return row as T
        if (!Object.hasOwn(row, column)) throw new Error(`Unknown D1 column: ${column}`)
        return row[column] as T
      },
      run: single,
      all: single,
      raw: unsupported,
    }
    statements.set(statement, query)
    return statement
  }

  const database: D1Database = {
    prepare: (sql) => wrap(db.prepare(sql)),
    async batch<T>(queries: D1PreparedStatement[]) {
      const batch = [authorize]
      for (const statement of queries) {
        const query = statements.get(statement)
        if (!query) throw new Error('MCP statements must belong to this credential')
        batch.push(query)
      }
      const results = await execute<T>(batch)
      results.shift()
      return results
    },
    exec: unsupported,
    dump: unsupported,
    withSession: unsupported,
  }
  guarded.set(database, unguarded(db))
  return database
}
