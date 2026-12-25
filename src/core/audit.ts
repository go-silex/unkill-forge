// The entry of a guarded change: it must immediately follow its mutation. When that mutation did not
// change exactly `changed` rows, the NOT NULL failure aborts the whole batch, including a delegated reference that `ensure`
// created first, so a refused change leaves no write. `refusedChange` recognises that failure.
export function auditGuarded(
  db: D1Database,
  at: number,
  memberId: string,
  action: string,
  detail: object,
  artefactId: string | null,
  changed = 1,
): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN changes() = ?7 THEN ?6 END)`)
    .bind(crypto.randomUUID(), at, memberId, action, artefactId, JSON.stringify(detail), changed)
}

export function refusedChange(error: unknown) {
  return (
    error instanceof Error &&
    /NOT NULL constraint failed: audit_log\.detail_json\b/.test(`${error.message} ${error.cause}`)
  )
}

// This must immediately follow the mutation it audits in the same batch. A function `at` is read after `prepare()`.
export function auditChange(
  db: D1Database,
  at: number | (() => number),
  memberId: string | null,
  action: string,
  detail: object,
  artefactId: string | null = null,
): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(
      crypto.randomUUID(),
      typeof at === 'number' ? at : at(),
      memberId,
      action,
      artefactId,
      JSON.stringify(detail),
    )
}
