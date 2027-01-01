import type { Runtime } from '../config'
import { type Actor, actorFacts, clientFacts, isDelegated } from './actor-projection'
import { accessRankSql, clientRankSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { searchArtefacts } from './catalogue'
import { listedSql } from './catalogue-consistency'

// What the folder holds for an internal person: whether they manage one of its documents, which is what opens
// its preview, and how many documents its client reads that they cannot open. That number says nothing else
// about them. `client`: the group of `clientRankSql`; without one, nothing is counted.
async function folderStanding({ env: { DB: db } }: Runtime, actor: Actor, tag: string, client?: string) {
  requireMember(actor, 'internal')
  const facts = actorFacts(actor)
  const row = await db
    .prepare(
      [
        'SELECT MAX(person = 3) AS manages, SUM(person = 0 AND client >= 1) AS unseen FROM (SELECT',
        accessRankSql('a', '?1', facts === undefined ? undefined : '?4'),
        'AS person,',
        client === undefined ? '?3' : clientRankSql('a', '?3', facts !== undefined),
        'AS client FROM artefact_tags t JOIN artefacts a ON a.id = t.artefact_id WHERE t.tag = ?2 AND',
        listedSql,
        ')',
      ].join(' '),
    )
    .bind(actor.id, tag, client ?? null, ...(facts === undefined ? [] : [facts]))
    .first<{ manages: number | null; unseen: number | null }>()
  return { manages: row?.manages === 1, unseen: row?.unseen ?? 0 }
}

export const managesFolder = async (runtime: Runtime, actor: Actor, tag: string) =>
  (await folderStanding(runtime, actor, tag)).manages

// The documents of a folder that a person with only this group reads, among those the actor reads, and the number
// of the others: a preview never shows a title its reader could not see. `group`: a local ID, or the
// application's reference; null without one.
export async function previewFolder(
  runtime: Runtime,
  actor: Actor,
  tag: string,
  group: string | null,
  cursor?: string,
) {
  const client = group === null ? undefined : isDelegated(actor) ? clientFacts(actor, group) : group
  const { manages, unseen } = await folderStanding(runtime, actor, tag, client)
  if (!manages)
    throw new ArtefactError('forbidden', 'Only a Manager of a document of the folder can preview it')
  if (client === undefined) return null
  const params = new URLSearchParams({ facet: tag })
  return { unseen, ...(await searchArtefacts(runtime, actor, params, undefined, cursor, false, client)) }
}
