import { ArtefactError } from './artefact-error'
import type { Grant } from './index'
import { grantBindings, liveGrantSource } from './oauth-grants'

type TokenAuthority = { memberId: string; generation: number; tokenId: string }
type McpAuthority = TokenAuthority | (Grant & { grantId: string })

const denied = 'forge_mcp_credential_revoked'

export class McpCredentialRevoked extends ArtefactError {
  constructor() {
    super('forbidden', 'This credential is no longer valid')
  }
}

function guard(db: D1Database, authority: McpAuthority) {
  const apiToken = 'tokenId' in authority
  const source = apiToken
    ? `FROM members m JOIN api_tokens t ON t.member_id = m.id
      WHERE m.id = ? AND m.generation = ? AND t.id = ? AND t.revoked_at IS NULL
        AND m.status = 'active' AND m.affiliation = 'internal'`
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

function unsupported(): never {
  // Only prepared queries can participate in the credential transaction.
  throw new Error('Unsupported MCP database operation')
}

export function mcpDatabase(db: D1Database, authority: McpAuthority): D1Database {
  const authorize = guard(db, authority)
  const statements = new WeakMap<D1PreparedStatement, D1PreparedStatement>()

  async function execute<T>(queries: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    try {
      return await db.batch<T>(queries)
    } catch (error) {
      if (error instanceof Error && `${error.message} ${error.cause}`.includes(denied)) {
        throw new McpCredentialRevoked()
      }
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

  return {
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
}
