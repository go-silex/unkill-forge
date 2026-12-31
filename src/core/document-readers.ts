import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql, type InternalAccess } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { type AudiencePreset, audiencePreset, hasGroupGrantsSql } from './artefact-grants'
import type { Visibility } from './artefact-head'
import { hasActiveShareLinksSql } from './catalogue-consistency'

// Who reads a document's shared comments from outside the team: anyone who signs in, the named groups with an active member, or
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
        WHERE ag.artefact_id = a.id AND g.affiliation = 'external' AND g.status = 'active'
        AND EXISTS (SELECT 1 FROM group_members gm JOIN members m ON m.id = gm.member_id
          WHERE gm.group_id = g.id AND m.affiliation = 'external' AND m.status = 'active'))`
      : `(SELECT json_group_array(1) FROM artefact_grants ag WHERE ag.artefact_id = a.id AND ag.group_id IS NULL
        AND ag.delegated_instance = json_extract(${facts}, '$.instance') AND ag.delegated_affiliation = 'external')`,
    ' AS outside FROM artefacts a WHERE a.id = ?1 AND a.deleted_at IS NULL AND ',
    accessRankSql('a', '?2', facts),
    ' >= 1',
  )
const standaloneSql = readersSql()
const delegatedSql = readersSql('?3')

// One statement decides access and reads the audience, so it never describes a state the actor cannot read.
export async function documentReaders(db: D1Database, actor: Actor, id: string): Promise<DocumentReaders> {
  const facts = actorFacts(actor)
  const row = await db
    .prepare(facts === undefined ? standaloneSql : delegatedSql)
    .bind(id, actor.id, ...(facts === undefined ? [] : [facts]))
    .first<{
      visibility: Visibility
      internalAccess: InternalAccess
      hasGroups: number
      shared: number
      outside: string
    }>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  const groups = JSON.parse(row.outside) as string[]
  const outside = groups.length === 0 ? null : facts === undefined ? groups : 'groups'
  return {
    scope: audiencePreset(row),
    shared: row.shared === 1,
    outside: row.visibility === 'public' ? 'anyone' : outside,
  }
}
