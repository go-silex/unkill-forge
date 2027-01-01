import type { Runtime } from '../config'
import { type Actor, actorFacts, clientFacts, isDelegated } from './actor-projection'
import { accessRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { searchArtefacts } from './catalogue'
import { listedSql } from './catalogue-consistency'

// Whether an internal person manages a document of the folder, which is what opens its preview.
export async function managesFolder({ env: { DB: db } }: Runtime, actor: Actor, tag: string) {
  requireMember(actor, 'internal')
  const facts = actorFacts(actor)
  const row = await db
    .prepare(
      [
        'SELECT 1 FROM artefact_tags t JOIN artefacts a ON a.id = t.artefact_id WHERE t.tag = ?2 AND',
        listedSql,
        'AND',
        accessRankSql('a', '?1', facts === undefined ? undefined : '?3'),
        '= 3 LIMIT 1',
      ].join(' '),
    )
    .bind(actor.id, tag, ...(facts === undefined ? [] : [facts]))
    .first()
  return row !== null
}

// The documents of a folder that a person with only this group reads, among those the actor reads: a preview
// never shows a title its reader could not see. `group`: a local ID, or the application's reference.
export async function previewFolder(
  runtime: Runtime,
  actor: Actor,
  tag: string,
  group: string,
  cursor?: string,
) {
  if (!(await managesFolder(runtime, actor, tag)))
    throw new ArtefactError('forbidden', 'Only a Manager of a document of the folder can preview it')
  const client = isDelegated(actor) ? clientFacts(actor, group) : group
  return searchArtefacts(
    runtime,
    actor,
    new URLSearchParams({ facet: tag }),
    undefined,
    cursor,
    false,
    client,
  )
}
