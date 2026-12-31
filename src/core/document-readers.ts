import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import type { Visibility } from './artefact-head'
import {
  type AudienceLevel,
  type AudienceLevelRow,
  audienceLevel,
  audienceLevelColumns,
} from './audience-level'

// Who reads a document's shared comments from outside the team: anyone who signs in, the named groups with an active member, or
// groups that this read cannot name, because delegated mode keeps no label. Share links never show comments.
export type OutsideReaders = 'anyone' | 'groups' | string[]
export type DocumentReaders = { level: AudienceLevel; outside: OutsideReaders | null }

const readersSql = (facts?: string) =>
  'SELECT a.visibility, '.concat(
    audienceLevelColumns('?2', facts),
    ', ',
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
    .first<AudienceLevelRow & { visibility: Visibility; outside: string }>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  const groups = JSON.parse(row.outside) as string[]
  const outside = groups.length === 0 ? null : facts === undefined ? groups : 'groups'
  return {
    level: audienceLevel(row),
    outside: row.visibility === 'public' ? 'anyone' : outside,
  }
}
