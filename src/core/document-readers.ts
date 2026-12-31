import { type Actor, actorFacts } from './actor-projection'
import type { InternalAccess } from './artefact-access'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import type { Visibility } from './artefact-head'
import { hasActiveShareLinksSql } from './catalogue-consistency'

// Who reads a document's shared comments from outside the team: anyone who signs in, the named groups, or
// groups that this read cannot name, because delegated mode keeps no label. Share links never show comments.
export type OutsideReaders = 'anyone' | 'groups' | string[]
export type DocumentReaders = { scope: AudiencePreset; shared: boolean; outside: OutsideReaders | null }

const readersSql = (facts?: string) =>
  'SELECT a.visibility, a.internal_access AS internalAccess, '.concat(
    hasGroupGrantsSql('a', facts),
    ' AS hasGroups, ',
    hasActiveShareLinksSql('a'),
    ' AS shared, ',
    facts === undefined
      ? `(SELECT json_group_array(g.name ORDER BY g.name) FROM artefact_grants ag JOIN groups g ON g.id = ag.group_id
        WHERE ag.artefact_id = a.id AND g.affiliation = 'external' AND g.status = 'active')`
      : `(SELECT json_group_array(1) FROM artefact_grants ag WHERE ag.artefact_id = a.id AND ag.group_id IS NULL
        AND ag.delegated_instance = json_extract(${facts}, '$.instance') AND ag.delegated_affiliation = 'external')`,
    ' AS outside FROM artefacts a WHERE a.id = ?1',
  )
const standaloneSql = readersSql()
const delegatedSql = readersSql('?2')

// The caller has already checked that the actor reads the document.
export async function documentReaders(db: D1Database, actor: Actor, id: string): Promise<DocumentReaders> {
  const facts = actorFacts(actor)
  const row = await db
    .prepare(facts === undefined ? standaloneSql : delegatedSql)
    .bind(id, ...(facts === undefined ? [] : [facts]))
    .first<{
      visibility: Visibility
      internalAccess: InternalAccess
      hasGroups: number
      shared: number
      outside: string
    }>()
  if (!row) throw new Error('Failed to read the document audience')
  const groups = JSON.parse(row.outside) as string[]
  const outside = groups.length === 0 ? null : facts === undefined ? groups : 'groups'
  return {
    scope: audiencePreset(row),
    shared: row.shared === 1,
    outside: row.visibility === 'public' ? 'anyone' : outside,
  }
}
