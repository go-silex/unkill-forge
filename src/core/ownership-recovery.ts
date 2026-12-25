import type { Runtime } from '../config'
import { isContextual } from './actor-projection'
import { requireMember } from './artefact-access'
import { artefactSlug } from './artefact-head'
import { usable } from './group-query'
import type { OperationContext } from './operation'
import { trimLookahead } from './pagination'
import { maxDescribedSubjects } from './provider-client'
import { pairKey } from './subject-confirmation'

// `recover`: the application says this very owner may not own a document in its context any more.
// `undetermined`: nobody can be asked about, since the document has no context of this instance or its
// owner is not a person of it. That alone never declares an ownership lost.
export type OwnerState = 'effective' | 'recover' | 'undetermined'
type Row = {
  slug: string
  title: string
  updatedAt: number
  ownerName: string
  context: string | null
  subject: string | null
}

const pageSql = `SELECT a.slug, a.title, a.updated_at AS updatedAt, owner.name AS ownerName,
    CASE WHEN a.context_instance = ?2 THEN a.context_ref END AS context,
    CASE WHEN owner.kind = 'delegated' AND owner.delegated_instance = ?2 AND owner.delegated_kind = 'human'
      THEN owner.delegated_subject END AS subject
  FROM artefacts a JOIN members owner ON owner.id = a.owner_id
  WHERE a.deleted_at IS NULL AND a.slug > ?1 ORDER BY a.slug LIMIT ?3`

// One page of live documents for a global administrator, with the state of their recorded owners as one
// description of that page alone tells it (contextual-authority-v2 §8). An answer that cannot be used
// refuses the page. It stores and changes nothing: a recovery is a transfer that asks again.
export async function ownershipRecovery(
  { env: { DB: db } }: Runtime,
  { actor, subjects }: OperationContext,
  cursor = '',
) {
  if (!isContextual(actor) || !subjects) throw new Error('A contextual operation has its subject query')
  requireMember(actor, 'admin')
  const { results } = await db
    .prepare(pageSql)
    .bind(artefactSlug.test(cursor) ? cursor : '', actor.delegated.instance, maxDescribedSubjects + 1)
    .all<Row>()
  const last = trimLookahead(results, maxDescribedSubjects)
  const rows = results.map(({ subject, context, ...row }) => {
    const asked = subject === null || context === null ? null : { subject, context }
    return { ...row, subject, context, asked, key: asked && pairKey(asked) }
  })
  const pairs = new Map(rows.flatMap(({ key, asked }) => (key && asked ? [[key, asked]] : [])))
  const described = pairs.size ? usable(await subjects.describe([...pairs.values()])).subjects : []
  const owners = new Map(described.map((entry) => [pairKey(entry), entry]))
  return {
    artefacts: rows.map(({ slug, title, updatedAt, ownerName, subject, context, key }) => {
      const found = key === null ? undefined : owners.get(key)
      const visible = found?.discoverable ? found : undefined
      const state: OwnerState = !visible ? 'undetermined' : visible.eligible_owner ? 'effective' : 'recover'
      // The name is shown with this answer only.
      const owner = { name: visible?.label, reference: subject ?? ownerName }
      return { slug, title, updatedAt, context, state, owner }
    }),
    nextCursor: last?.slug,
  }
}
