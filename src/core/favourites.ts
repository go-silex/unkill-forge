import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { catalogueListSql } from './catalogue-consistency'

const unreadable = 'forge_favourite_unreadable'

// A favourite belongs to the actor's ID: the local member, or delegated the attribution reference.
// Readability is decided with the operation's facts in the same transaction as the change.
export async function setFavourite(
  runtime: Runtime,
  actor: Actor,
  artefactId: string,
  saved: boolean,
): Promise<void> {
  requireMember(actor)
  const { DB: db } = runtime.env
  const facts = actorFacts(actor)
  const values = facts === undefined ? [artefactId, actor.id] : [artefactId, actor.id, facts]
  const readable =
    'SELECT 1 FROM artefacts a WHERE a.id = ?1 AND a.deleted_at IS NULL AND ' +
    accessRankSql('a', '?2', facts === undefined ? undefined : '?3') +
    ' > 0'
  if (isDelegated(actor) && saved) {
    // Saving writes the reference first; an unreadable artefact aborts the batch, reference included.
    try {
      await db.batch([
        actor.delegated.ensure,
        db
          .prepare(`SELECT CASE WHEN NOT EXISTS (${readable}) THEN json_extract('{}', '${unreadable}') END`)
          .bind(...values),
        db
          .prepare(
            'INSERT INTO artefact_favourites (artefact_id, member_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING',
          )
          .bind(artefactId, actor.id),
      ])
    } catch (error) {
      if (error instanceof Error && `${error.message} ${error.cause}`.includes(unreadable))
        throw new ArtefactError('not_found', 'Artefact not found')
      throw error
    }
    return
  }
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
  const [, access] = await db.batch([change.bind(...values), db.prepare(readable).bind(...values)])
  if (access.results.length === 0) throw new ArtefactError('not_found', 'Artefact not found')
}

export async function hasReadableFavourites(
  runtime: Runtime,
  member: Actor,
  archived = false,
): Promise<boolean> {
  requireMember(member)
  const facts = actorFacts(member)
  const row = await runtime.env.DB.prepare(
    'SELECT 1 FROM artefact_favourites f JOIN artefacts a ON a.id = f.artefact_id WHERE f.member_id = ?1 AND ' +
      catalogueListSql(archived) +
      ' AND ' +
      accessRankSql('a', '?1', facts === undefined ? undefined : '?2') +
      ' > 0 LIMIT 1',
  )
    .bind(member.id, ...(facts === undefined ? [] : [facts]))
    .first()
  return row !== null
}
