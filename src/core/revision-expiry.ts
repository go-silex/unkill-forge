import type { Config } from '../config'

// The approved maximum lifetime of a protected opening (ADR-0002 §5), fixed at its decision.
export const openingMs = 300_000

// Binds the `before` parameter below. Standalone has no protected opening, so the count decides alone.
export function supersededBefore(config: Config, now: number): number | null {
  return config.authority.mode === 'delegated' ? now - openingMs : null
}

// The one definition of an expired revision of a live artefact, for the pruning in the publication
// batch, the scheduled sweep and the reads of a protected opening: beyond the retention count and, in
// delegated mode, superseded for longer than an opening can last. The successor's creation is when a
// revision was superseded; its own age proves nothing. Paths that delete nothing keep the count alone.
// `revision` is an alias of `revisions`; the others are fixed expressions or parameter slots.
export function expiredRevisionSql(revision: string, head: string, retention: string, before: string) {
  return `(${revision}.number <= ${head} - ${retention} AND (${before} IS NULL OR (
    SELECT successor.created_at FROM revisions successor
    WHERE successor.artefact_id = ${revision}.artefact_id AND successor.number > ${revision}.number
    ORDER BY successor.number LIMIT 1
  ) < ${before}))`
}
