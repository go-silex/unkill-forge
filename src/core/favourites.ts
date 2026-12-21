import type { Runtime } from '../config'
import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import type { Member } from './index'

export async function setFavourite(
  runtime: Runtime,
  member: Member,
  artefactId: string,
  saved: boolean,
): Promise<void> {
  requireMember(member)
  const { DB: db } = runtime.env
  const readable =
    'SELECT 1 FROM artefacts a WHERE a.id = ?1 AND a.deleted_at IS NULL AND ' +
    accessRankSql('a', '?2') +
    ' > 0'
  const change = saved
    ? db.prepare(
        'INSERT INTO artefact_favourites (artefact_id, member_id) SELECT ?1, ?2 WHERE EXISTS (' +
          readable +
          ') ON CONFLICT DO NOTHING',
      )
    : db.prepare(
        'DELETE FROM artefact_favourites WHERE artefact_id = ?1 AND member_id = ?2 AND EXISTS (' +
          readable +
          ')',
      )
  // Check and mutate in the same transaction, including on idempotent repeats.
  const [, access] = await db.batch([
    change.bind(artefactId, member.id),
    db.prepare(readable).bind(artefactId, member.id),
  ])
  if (access.results.length === 0) throw new ArtefactError('not_found', 'Artefact not found')
}

export async function hasReadableFavourites(runtime: Runtime, member: Actor): Promise<boolean> {
  requireMember(member)
  const facts = actorFacts(member)
  const row = await runtime.env.DB.prepare(
    'SELECT 1 FROM artefact_favourites f JOIN artefacts a ON a.id = f.artefact_id WHERE f.member_id = ?1 AND a.deleted_at IS NULL AND ' +
      accessRankSql('a', '?1', facts === undefined ? undefined : '?2') +
      ' > 0 LIMIT 1',
  )
    .bind(member.id, ...(facts === undefined ? [] : [facts]))
    .first()
  return row !== null
}
