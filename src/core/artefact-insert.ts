import { type Actor, actorFacts } from './actor-projection'
import { activeInternalSql } from './artefact-access'
import type { Visibility } from './artefact-head'
import { auditChange } from './audit'
import { auditDetail } from './delegated-audience-plan'
import { parseDelegatedGrants, upsertDelegatedGrants } from './delegated-grants'

// The person a delegated operation creates a document for, with the one context it settled
// (`delegated-creation.ts`). Not an `Actor`: it has no rank on any existing document.
export type DelegatedCreator = {
  id: string
  ensure: D1PreparedStatement
  instance: string
  context: string
  // The initial audience the operation decided; `grants` as `planInitialGrants` prepared them.
  visibility: Visibility
  inheritsAccess: boolean
  grants: string
}

export function isCreator(author: Actor | DelegatedCreator): author is DelegatedCreator {
  return 'context' in author
}

// The statements that insert a new document, with a creator's initial audience. A slug that is reserved, or
// an actor who may not create, gives a NULL slug, which aborts the batch.
export function insertArtefact(
  db: D1Database,
  author: Actor | DelegatedCreator,
  { id, slug, title, now }: { id: string; slug: string; title: string; now: number },
) {
  if (isCreator(author)) {
    const { id: actorId, instance, context, visibility, inheritsAccess, grants } = author
    const statements = [
      db
        .prepare(`INSERT INTO artefacts
        (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id,
          internal_access, context_instance, context_ref, inherits_access)
        VALUES (?1, CASE WHEN NOT EXISTS (
          SELECT 1 FROM reserved_lifecycle_slugs WHERE slug = ?2
        ) THEN ?2 END, ?3, ?6, 0, ?4, ?5, ?5, ?4, 'none', ?7, ?8, ?9)`)
        .bind(id, slug, title, actorId, now, visibility, instance, context, Number(inheritsAccess)),
    ]
    // Choices are recorded against the default document: private, without groups, open to its context.
    if (!inheritsAccess)
      statements.push(
        auditChange(db, now, actorId, 'artefact.inherited_access', { before: true, after: false }, id),
      )
    if (visibility === 'public')
      statements.push(auditChange(db, now, actorId, 'artefact.visibility', { visibility }, id))
    const writes = parseDelegatedGrants(grants)
    if (writes.length) {
      const detail = auditDetail({ removed: [], writes, before: [], hidden: [] })
      statements.push(
        auditChange(db, now, actorId, 'artefact.audience', detail, id),
        upsertDelegatedGrants(db, { id, actorId, now }, instance, grants),
      )
    }
    return statements
  }
  const facts = actorFacts(author)
  return [
    db
      .prepare(
        `INSERT INTO artefacts
          (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id)
          VALUES (?1, CASE WHEN NOT EXISTS (
            SELECT 1 FROM reserved_lifecycle_slugs WHERE slug = ?2
          ) AND `.concat(
          activeInternalSql('?4', facts === undefined ? undefined : '?6'),
          ` THEN ?2 END, ?3, 'private', 0, ?4, ?5, ?5, ?4)`,
        ),
      )
      .bind(id, slug, title, author.id, now, ...(facts === undefined ? [] : [facts])),
  ]
}
