import type { Runtime } from '../config'
import { isDelegated } from './actor-projection'
import { IdentityRefusal } from './artefact-error'
import type { OperationContext } from './operation'

// By the reference that Forge stores for a person of the application: the name to show, or `null` without
// one. Anyone else already has a name.
export type DocumentPeople = ReadonlyMap<string, string | null>

// The owner and the authors of these revisions. A service or a person of another instance cannot be asked
// about, and nobody can without a context.
const peopleSql = `SELECT person.delegated_subject AS reference,
    CASE WHEN person.delegated_kind = 'human' AND person.delegated_instance = ?2 AND a.context_instance = ?2
      THEN a.context_ref END AS context
  FROM artefacts a JOIN members person ON person.id IN (SELECT a.owner_id UNION
    SELECT created_by FROM revisions WHERE artefact_id = ?1 AND number IN (SELECT value FROM json_each(?3)))
  WHERE a.id = ?1 AND person.kind = 'delegated'`

// What the application calls them now, in the operation's one query, for this answer only: nothing is
// stored, and an application that does not answer only leaves them without a name. One that refuses the
// caller's identity denies the operation, as for any other query.
export async function documentPeople(
  { env: { DB: db } }: Runtime,
  { actor, subjects }: Pick<OperationContext, 'actor' | 'subjects'>,
  id: string,
  revisions: readonly number[],
): Promise<DocumentPeople> {
  const people = new Map<string, string | null>()
  if (!isDelegated(actor)) return people
  const { results } = await db
    .prepare(peopleSql)
    .bind(id, actor.delegated.instance, JSON.stringify(revisions))
    .all<{ reference: string; context: string | null }>()
  for (const { reference } of results) people.set(reference, null)
  const pairs = results.flatMap(({ reference, context }) =>
    context === null ? [] : [{ subject: reference, context }],
  )
  if (!subjects || !pairs.length) return people
  const answer = await subjects.describe(pairs)
  if (answer.outcome === 'refused') throw new IdentityRefusal('This identity has no access')
  if (answer.outcome !== 'described') return people
  for (const person of answer.subjects)
    if (person.discoverable && person.label !== undefined) people.set(person.subject, person.label)
  return people
}
