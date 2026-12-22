import { type Actor, actorFacts } from './actor-projection'
import { activeInternalSql } from './artefact-access'
import type { Visibility } from './artefact-head'

// The person a contract version 2 operation creates a document for, with the one context it settled
// (`contextual-creation.ts`). Not an `Actor`: it has no rank on any existing document.
export type ContextualCreator = {
  id: string
  ensure: D1PreparedStatement
  instance: string
  context: string
  visibility: Visibility
}

export function isCreator(author: Actor | ContextualCreator): author is ContextualCreator {
  return 'context' in author
}

// The row of a new document. A slug that is reserved, or an actor who may not create, gives a NULL slug,
// which aborts the batch.
export function insertArtefact(
  db: D1Database,
  author: Actor | ContextualCreator,
  { id, slug, title, now }: { id: string; slug: string; title: string; now: number },
) {
  if (isCreator(author)) {
    // Starts closed; the batch then raises internal access through the audited audience write.
    return db
      .prepare(`INSERT INTO artefacts
        (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, owner_id,
          internal_access, context_instance, context_ref)
        VALUES (?1, CASE WHEN NOT EXISTS (
          SELECT 1 FROM reserved_lifecycle_slugs WHERE slug = ?2
        ) THEN ?2 END, ?3, ?6, 0, ?4, ?5, ?5, ?4, 'none', ?7, ?8)`)
      .bind(id, slug, title, author.id, now, author.visibility, author.instance, author.context)
  }
  const facts = actorFacts(author)
  return db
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
    .bind(id, slug, title, author.id, now, ...(facts === undefined ? [] : [facts]))
}
