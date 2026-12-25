import {
  actorQuery,
  type ContextFacts,
  type ContextualVersion,
  confirmContextualActor,
} from '../src/core/actor-confirmation'
import { projectContextualActor } from '../src/core/actor-projection'
import type { InternalAccess } from '../src/core/artefact-access'
import type { Visibility } from '../src/core/artefact-head'
import { attributionReference } from '../src/core/attribution'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import type { DelegatedActor } from '../src/core/delegated-identity'
import { commitRevision } from '../src/core/revision-commit'
import { db } from './actor-projection-helpers'
import { type Facts, instance } from './contextual-operation-harness'
import { runtime } from './delegated-operation-harness'

// Synthetic documents and confirmed actors of the contextual versions, for the rules on existing documents.
export const attached = (ref: string, held: Partial<ContextFacts> = {}): ContextFacts => ({
  ref,
  kind: 'unit',
  create: false,
  receive_internal: false,
  target_internal: false,
  open_identified: false,
  open_anonymous: false,
  ...held,
})

// The same attachment under contract version 3, inheriting nothing and without powers unless named.
export const inheriting = (
  ref: string,
  held: Partial<Extract<ContextFacts, { inherited_rank: unknown }>> = {},
): ContextFacts => ({
  ref,
  kind: 'unit',
  create: false,
  inherited_rank: 'none',
  target_internal: false,
  open_identified: false,
  open_anonymous: false,
  ...held,
})

export async function contextualActor(
  who: string | DelegatedActor,
  facts: Partial<Facts> = {},
  at = instance,
  version: ContextualVersion = '2',
) {
  const actor = typeof who === 'string' ? { kind: 'human' as const, subject: who } : who
  const bound = { instance: at, actor }
  const query = actorQuery(bound, version)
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
  const projected = await projectContextualActor(
    db,
    bound,
    confirmContextualActor(query, { status: 200, body }),
    version,
  )
  if (!projected) throw new Error('Expected confirmed facts')
  return projected
}

export type DocumentSeed = {
  slug: string
  context: string | null
  owner: string
  visibility?: Visibility
  internalAccess?: InternalAccess
  grants?: {
    reference: string
    affiliation: 'internal' | 'external'
    access: 'reader' | 'editor' | 'manager'
  }[]
  at?: string
}
// A document created in its context through the revision batch every contextual creation uses.
export async function contextualDocument(seed: DocumentSeed) {
  const { slug, context, visibility = 'private', internalAccess = 'none', grants = [], at = instance } = seed
  const id = crypto.randomUUID()
  const { memberId, ensure } = await attributionReference(db, at, { kind: 'human', subject: seed.owner })
  const written = prepareDelegatedGrants(grants)
  if (context === null) {
    // Data that predates contract version 2: no contextual write ever creates it.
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
    { id: memberId, ensure, instance: at, context, visibility, internalAccess, grants: written },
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
  return id
}

// The date a trash page shows for this document, which its restore form sends back.
export const deletion = (id: string) =>
  db.prepare('SELECT deleted_at FROM artefacts WHERE id = ?').bind(id).first<number>('deleted_at')
