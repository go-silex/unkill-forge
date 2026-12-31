import { actorQuery, confirmActor } from '../src/core/actor-confirmation'
import { projectDelegatedActor } from '../src/core/actor-projection'
import type { InternalAccess } from '../src/core/artefact-access'
import type { Visibility } from '../src/core/artefact-head'
import { attributionReference } from '../src/core/attribution'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import type { DelegatedActor } from '../src/core/delegated-identity'
import { commitRevision } from '../src/core/revision-commit'
import { db } from './actor-projection-helpers'
import { type Facts, instance } from './delegated-examples-harness'
import { runtime } from './delegated-operation-harness'

// Synthetic documents and confirmed actors, for the rules on existing documents.
export async function delegatedActor(
  who: string | DelegatedActor,
  facts: Partial<Facts> = {},
  at = instance,
) {
  const actor = typeof who === 'string' ? { kind: 'human' as const, subject: who } : who
  const bound = { instance: at, actor }
  const query = actorQuery(bound)
  const body = {
    ...query,
    facts: {
      status: 'active',
      affiliation: 'internal',
      administration: { global: false, scopes: [] },
      groups: [],
      contexts: [],
      ...facts,
    },
  }
  const projected = await projectDelegatedActor(db, bound, confirmActor(query, { status: 200, body }))
  if (!projected) throw new Error('Expected confirmed facts')
  return projected
}

export type DocumentSeed = {
  slug: string
  context: string | null
  owner: string
  visibility?: Visibility
  // A level stored before the delegated mode, which counts for nobody. 'none' unless named.
  internalAccess?: InternalAccess
  // Whether people get their rank in the context on this document. They do unless named.
  inheritsAccess?: boolean
  grants?: {
    reference: string
    affiliation: 'internal' | 'external'
    access: 'reader' | 'editor' | 'manager'
  }[]
  at?: string
}
// A document created in its context through the revision batch every delegated creation uses.
export async function delegatedDocument(seed: DocumentSeed) {
  const { slug, context, visibility = 'private', internalAccess = 'none', grants = [], at = instance } = seed
  const { inheritsAccess = true } = seed
  const id = crypto.randomUUID()
  const { memberId, ensure } = await attributionReference(db, at, { kind: 'human', subject: seed.owner })
  const written = prepareDelegatedGrants(grants)
  if (context === null) {
    // Data that predates contexts: no delegated write ever creates it.
    await db.batch([
      ensure,
      db
        .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
          updated_at, owner_id, internal_access) VALUES (?1, ?2, ?2, ?3, 1, ?4, 1, 1, ?4, ?5)`)
        .bind(id, slug, visibility, memberId, internalAccess),
      db
        .prepare('INSERT INTO revisions (artefact_id, number, created_by, created_at) VALUES (?, 1, ?, 1)')
        .bind(id, memberId),
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          VALUES (?, 1, 'index.html', ?, 1, 'text/html')`)
        .bind(id, '0'.repeat(64)),
      upsertDelegatedGrants(db, { id, actorId: memberId, now: 1 }, at, written),
    ])
    return id
  }
  await commitRevision(
    runtime,
    { id: memberId, ensure, instance: at, context, visibility, grants: written },
    {
      id,
      slug,
      current: 0,
      action: 'artefact.publish',
      mode: 'replace',
      carry: [],
      newFiles: [{ path: 'index.html', size: 1, type: 'text/html', sha256: '0'.repeat(64) }],
      uploaded: [],
      notes: { global: 'Synthetic note', slidesJson: '[]' },
    },
  )
  await db
    .prepare('UPDATE artefacts SET internal_access = ?, inherits_access = ? WHERE id = ?')
    .bind(internalAccess, Number(inheritsAccess), id)
    .run()
  return id
}

// The date a trash page shows for this document, which its restore form sends back.
export const deletion = (id: string) =>
  db.prepare('SELECT deleted_at FROM artefacts WHERE id = ?').bind(id).first<number>('deleted_at')
